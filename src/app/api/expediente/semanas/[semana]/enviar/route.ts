import { NextResponse } from "next/server";
import { somarDias } from "@/lib/capacidade/datas";
import { avisarQuemAcompanha } from "@/lib/expediente/avisar";
import {
  compararComReferencia,
  demandasDaSemana,
  fotografarSemana,
  referenciaFixa,
  segundaDe,
  textoPlanejamento,
  type ComparacaoReferencia,
} from "@/lib/expediente/regras";
import { getExpedienteStore } from "@/lib/expediente/store";
import { ehYmdReal } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { getTaskStore } from "@/lib/tasks/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ semana: string }> };

/**
 * Envia o planejamento da semana do usuário logado a quem acompanha a equipe.
 *
 * O plano são as metas já lançadas nos dias da semana. O envio as fotografa na
 * referência — "o planejado" — e avisa. Pode ser reenviado depois de ajustes; a
 * partir do segundo envio o aviso sai como "Planejamento atualizado". O que o
 * reenvio faz com a referência depende da janela de montagem (`fimDaMontagem`):
 *
 * - sem referência (primeiro envio, ou semana enviada antes desta versão): forma;
 * - dentro da janela: refaz, porque o ajuste do dia do envio ainda é planejamento;
 * - depois dela: mantém, e o aviso diz o que mudou desde o envio. Refazer ali
 *   apagaria a comparação entre o planejado e o realizado.
 */
export async function POST(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { semana } = await ctx.params;
  if (!ehYmdReal(semana) || segundaDe(semana) !== semana) {
    return NextResponse.json({ error: "Informe a segunda-feira da semana (yyyy-mm-dd)." }, { status: 400 });
  }

  // Calendário de São Paulo, como no encerramento do dia.
  const hoje = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
  const ate = somarDias(semana, 7);
  if (ate <= hoje) {
    return NextResponse.json({ error: "Esta semana já terminou." }, { status: 409 });
  }

  const store = getExpedienteStore();
  const metas = await store.listMetas({ usuarioEmail: me.email, desde: semana, ate });
  const vigentes = metas.filter((m) => m.status !== "cancelada");
  if (vigentes.length === 0) {
    return NextResponse.json({ error: "Lance as metas dos dias da semana antes de enviar o planejamento." }, { status: 422 });
  }

  const anterior = await store.getSemana(me.email, semana);
  const envios = (anterior?.envios ?? 0) + 1;
  const agora = new Date().toISOString();

  let itens = anterior?.itens ?? [];
  let referenciaEm = anterior?.referenciaEm ?? "";
  let diferencas: ComparacaoReferencia | null = null;
  if (!anterior?.referenciaEm) {
    itens = fotografarSemana(metas, hoje);
    referenciaEm = agora;
  } else if (!referenciaFixa(anterior, hoje)) {
    itens = fotografarSemana(metas, hoje);
  } else {
    const alteracoes = await store.listAlteracoes({ usuarioEmail: me.email, desde: semana, ate });
    diferencas = compararComReferencia(anterior, metas, alteracoes);
  }

  const plano = await store.salvarSemana({
    usuarioEmail: me.email,
    semana,
    enviadoEm: agora,
    envios,
    metas: vigentes.length,
    itens,
    referenciaEm,
  });

  const demandas = demandasDaSemana(metas, await getTaskStore().list());
  const { titulo, mensagem } = textoPlanejamento(me.name || me.email, semana, metas, demandas, envios > 1, diferencas);
  const avisados = await avisarQuemAcompanha(me.email, {
    tipo: "expediente_planejamento",
    titulo,
    mensagem,
    link: `/expediente?usuario=${encodeURIComponent(me.email)}&dia=${semana}&visao=semana`,
  });

  return NextResponse.json({ plano, avisados, diferencas });
}
