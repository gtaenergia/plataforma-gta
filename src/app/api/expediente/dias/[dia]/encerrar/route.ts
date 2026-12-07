import { NextResponse } from "next/server";
import { somarDias } from "@/lib/capacidade/datas";
import { avisarQuemAcompanha } from "@/lib/expediente/avisar";
import {
  alteracoesEmOutrosDias,
  diaEmSaoPaulo,
  diaPlanejado,
  limitesDoDia,
  minutosApontados,
  naoPlanejada,
  ordenarMetas,
  segundaDe,
  textoNotificacao,
} from "@/lib/expediente/regras";
import { getExpedienteStore } from "@/lib/expediente/store";
import { ehYmdReal, encerrarDiaSchema, estaEncerrado } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { getTrackerStore } from "@/lib/tracker/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ dia: string }> };

/**
 * Encerra o expediente do usuário logado no dia.
 *
 * Nada impede o encerramento (decisão de 12/2026): sem lista de pendências, sem
 * justificativa obrigatória, sem exigir o resultado de cada meta. A meta que
 * ficou pendente aparece assim no aviso e no painel. Nenhuma meta é criada nem
 * movida para outros dias — a reprogramação automática saiu junto com o
 * "Encaminhamento".
 *
 * O cronômetro que ainda corre, iniciado neste dia, para no instante do
 * encerramento: o relatório fotografa as horas do dia, e o lançamento aberto
 * continuaria somando horas num dia já encerrado.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { dia } = await ctx.params;
  if (!ehYmdReal(dia)) return NextResponse.json({ error: "Data inválida." }, { status: 400 });
  // O dia no fuso de São Paulo: o servidor em UTC já está "amanhã" a partir
  // das 21h, e recusaria o encerramento de quem trabalha à noite.
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  if (dia > hoje) {
    return NextResponse.json({ error: "Não é possível encerrar um expediente que ainda não começou." }, { status: 409 });
  }

  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    // Corpo vazio vale: a observação de horário é opcional.
  }
  const parsed = encerrarDiaSchema.safeParse(body ?? {});
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }
  const { justificativaHorario } = parsed.data;

  const store = getExpedienteStore();
  const anterior = await store.getDia(me.email, dia);
  if (estaEncerrado(anterior)) {
    return NextResponse.json({ error: "Este dia já está encerrado." }, { status: 409 });
  }

  // As metas do dia, inclusive a de vários dias que está em andamento nele.
  const metas = ordenarMetas(await store.listMetas({ usuarioEmail: me.email, desde: dia, ate: somarDias(dia, 1), emAndamento: true }));

  const { desde, ate } = limitesDoDia(dia);
  const tracker = getTrackerStore();
  let entradas = await tracker.list({ usuarioEmail: me.email, desde, ate });
  const rodando = entradas.find((e) => !e.fim && diaEmSaoPaulo(e.inicio) === dia);
  if (rodando) {
    await tracker.pararRodando(me.email, new Date().toISOString());
    entradas = await tracker.list({ usuarioEmail: me.email, desde, ate });
  }
  // O horário é o do Apontamentos, no calendário de São Paulo — nunca um
  // número enviado pela tela.
  const apontados = minutosApontados(entradas, desde, ate);

  const encerramentos = (anterior?.encerramentos ?? 0) + 1;
  const registro = await store.salvarDia({
    usuarioEmail: me.email,
    dia,
    encerradoEm: new Date().toISOString(),
    encerramentos,
    justificativaHorario,
    minutosApontados: apontados,
    minutosJornada: 0,
  });

  // O que mudou no planejamento entra no aviso, e não num aviso próprio: as
  // canceladas do dia saem das próprias metas; as alterações feitas hoje em
  // metas de outros dias e as não planejadas do dia, dos registros.
  // O dia já está gravado como encerrado: se estas leituras falharem, o aviso
  // sai sem essas partes, em vez de não sair.
  const idsDoDia = new Set(metas.map((m) => m.id));
  let extras: { alteracoes: number; naoPlanejadas: number } | undefined;
  try {
    const [planoSemana, registrosDoDia] = await Promise.all([
      store.getSemana(me.email, segundaDe(dia)),
      store.listAlteracoesCriadasEntre(me.email, desde, ate),
    ]);
    const alteradas = new Set([...idsDoDia, ...registrosDoDia.map((a) => a.metaId)]);
    const registrosDasMetas = await store.listAlteracoesDasMetas([...alteradas]);
    extras = {
      alteracoes: alteracoesEmOutrosDias(registrosDoDia, idsDoDia, (id) => diaPlanejado({ id }, planoSemana, hoje, registrosDasMetas)),
      naoPlanejadas: metas.filter((m) => m.status !== "cancelada" && naoPlanejada(m, planoSemana, hoje, registrosDasMetas)).length,
    };
  } catch (e) {
    console.error("[expediente] falha ao apurar as alterações no planejamento para o aviso", e);
  }

  const { titulo, mensagem } = textoNotificacao(me.name || me.email, dia, metas, apontados, encerramentos > 1, extras);
  const avisados = await avisarQuemAcompanha(me.email, {
    tipo: "expediente_encerrado",
    titulo,
    mensagem,
    link: `/expediente?usuario=${encodeURIComponent(me.email)}&dia=${dia}`,
  });

  return NextResponse.json({ dia: registro, avisados, cronometroParado: Boolean(rodando) });
}
