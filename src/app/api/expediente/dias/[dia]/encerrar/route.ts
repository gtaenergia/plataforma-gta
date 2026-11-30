import { NextResponse } from "next/server";
import { somarDias } from "@/lib/capacidade/datas";
import { getConfigCapacidade } from "@/lib/capacidade/config";
import { avisarQuemAcompanha } from "@/lib/expediente/avisar";
import {
  alteracoesEmOutrosDias,
  copiaTrabalhada,
  diaPlanejado,
  jornadaDoDia,
  limitesDoDia,
  minutosApontados,
  naoPlanejada,
  ordenarMetas,
  planejarReprogramacoes,
  segundaDe,
  textoNotificacao,
  validarEncerramento,
} from "@/lib/expediente/regras";
import { sincronizarReferencia } from "@/lib/expediente/referencia";
import { getExpedienteStore } from "@/lib/expediente/store";
import { ehYmdReal, encerrarDiaSchema, estaEncerrado } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { getTrackerStore } from "@/lib/tracker/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ dia: string }> };

/**
 * Encerra o expediente do usuário logado no dia.
 *
 * A ordem importa: validar tudo antes de gravar qualquer coisa, gravar o
 * encerramento, levar as metas reprogramadas para os dias escolhidos e só então
 * avisar. Se a reprogramação falhar no meio, o dia fica encerrado com parte das
 * cópias — e encerrar de novo completa o resto, porque `planejarReprogramacoes`
 * compara com o que já existe em vez de criar às cegas.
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
    // Corpo vazio vale: a justificativa só é exigida quando falta horário.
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

  const metas = ordenarMetas(await store.listMetas({ usuarioEmail: me.email, desde: dia, ate: somarDias(dia, 1) }));

  // O horário é o do Apontamentos, no calendário de São Paulo — nunca um
  // número enviado pela tela.
  const { desde, ate } = limitesDoDia(dia);
  const tracker = getTrackerStore();
  const entradas = await tracker.list({ usuarioEmail: me.email, desde, ate });
  const apontados = minutosApontados(entradas, desde, ate);
  const jornada = jornadaDoDia(await getConfigCapacidade(), me.email, dia);

  // O cronômetro ligado a uma meta deste dia começou neste dia (o vínculo é
  // pelo início), então já está em `entradas`: a consulta devolve quem sobrepõe
  // o dia, e o que ainda corre alcança o presente.
  const idsDoDia = new Set(metas.map((m) => m.id));
  const metasEmAndamento = new Set(entradas.filter((e) => !e.fim && e.metaId && idsDoDia.has(e.metaId)).map((e) => e.metaId!));

  const destinos = [...new Set(metas.map((m) => m.reprogramadaPara).filter(Boolean))];
  const diasEncerrados = new Set<string>();
  for (const d of destinos) if (estaEncerrado(await store.getDia(me.email, d))) diasEncerrados.add(d);

  // A cópia com horas apontadas conta como trabalhada mesmo ainda pendente:
  // movê-la ou apagá-la deixaria essas horas ligadas a outro dia, ou a nada. A
  // com registro de alteração também: a pessoa a levou para outro dia (ou a
  // cancelou), e o reencerramento não pode desfazer isso calado.
  // Lida ANTES de validar, porque ela também decide quais datas valem.
  const copias = await store.listCopias(metas.map((m) => m.id));
  const idsCopias = copias.map((c) => c.id);
  const [comHoras, registrosCopias] = await Promise.all([tracker.metasComHoras(idsCopias), store.listAlteracoesDasMetas(idsCopias)]);
  const trabalhadas = new Set([...comHoras, ...registrosCopias.map((a) => a.metaId)]);
  const copiasTrabalhadas = new Map(copias.filter((c) => copiaTrabalhada(c, trabalhadas)).map((c) => [c.origemId, c.dia]));

  const pendencias = validarEncerramento({
    dia,
    metas,
    minutosApontados: apontados,
    minutosJornada: jornada,
    justificativaHorario,
    diasEncerrados,
    metasEmAndamento,
    copiasTrabalhadas,
  });
  if (pendencias.length > 0) {
    return NextResponse.json({ error: "Há pendências para encerrar o expediente.", pendencias }, { status: 422 });
  }

  const encerramentos = (anterior?.encerramentos ?? 0) + 1;
  const registro = await store.salvarDia({
    usuarioEmail: me.email,
    dia,
    encerradoEm: new Date().toISOString(),
    encerramentos,
    justificativaHorario,
    minutosApontados: apontados,
    minutosJornada: jornada,
  });

  const plano = planejarReprogramacoes(metas, copias, trabalhadas);
  for (const nova of plano.criar) await store.createMeta(nova);
  for (const { id, dia: novoDia } of plano.mover) await store.updateMeta(id, { dia: novoDia });
  for (const id of plano.remover) await store.removeMeta(id);

  // A cópia que chega a uma semana ainda em montagem entra no planejado dela,
  // como a meta incluída à mão.
  const copiasPorId = new Map(copias.map((c) => [c.id, c]));
  const diasTocados = [
    ...plano.criar.map((n) => n.dia),
    ...plano.mover.flatMap((m) => [m.dia, copiasPorId.get(m.id)?.dia ?? m.dia]),
    ...plano.remover.map((id) => copiasPorId.get(id)?.dia ?? ""),
  ].filter(Boolean);
  for (const s of new Set(diasTocados.map(segundaDe))) await sincronizarReferencia(store, me.email, s, hoje);

  // O que mudou no planejamento entra aqui, e não num aviso próprio: as
  // canceladas do dia saem das próprias metas; as alterações feitas hoje em
  // metas de outros dias e as não planejadas do dia, dos registros. O histórico
  // inteiro das metas alteradas hoje dá o dia planejado de cada uma — a que foi
  // e voltou a ele não conta, como no painel.
  // O dia já está gravado como encerrado: se estas leituras falharem, o aviso
  // sai sem as partes novas, em vez de não sair (e encerrar de novo seria
  // recusado).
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

  const { titulo, mensagem } = textoNotificacao(me.name || me.email, dia, metas, apontados, jornada, encerramentos > 1, extras);
  const avisados = await avisarQuemAcompanha(me.email, {
    tipo: "expediente_encerrado",
    titulo,
    mensagem,
    link: `/expediente?usuario=${encodeURIComponent(me.email)}&dia=${dia}`,
  });

  return NextResponse.json({ dia: registro, reprogramadas: plano.criar.length + plano.mover.length, avisados });
}
