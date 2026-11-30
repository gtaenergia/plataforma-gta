import { somarDias } from "@/lib/capacidade/datas";
import { diaEmSaoPaulo, fotografarSemana, mesmosItens, origensNaSemana, referenciaFixa, segundaDe } from "./regras";
import type { ExpedienteStore } from "./store";
import type { Meta, Ymd } from "./types";

/**
 * A referência do planejamento acompanhando o plano enquanto a semana está em
 * montagem (ver `fimDaMontagem`).
 *
 * SOMENTE SERVIDOR (lê e grava o store do Expediente).
 */

/** O dia de hoje no calendário de São Paulo — o servidor roda em UTC. */
export function hojeEmSaoPaulo(): Ymd {
  return diaEmSaoPaulo(new Date().toISOString());
}

/**
 * Refaz os itens da referência da semana que contém `dia`, se ela ainda está em
 * montagem. Chamada depois de cada gravação de meta: é o que deixa o ajuste do
 * próprio dia do envio entrar no planejado sem pedir nada. Semana sem referência
 * (nunca enviada, ou enviada antes desta versão) e referência já fixa ficam
 * como estão — a fixa é justamente o que não pode mudar.
 *
 * Melhor esforço: quem chama já gravou a meta, o encerramento ou a alteração, e
 * uma falha aqui não pode virar erro sobre o que foi gravado. A tela diria "Não
 * foi possível incluir a meta.", a pessoa incluiria de novo e a meta ficaria
 * duplicada; no encerramento, o aviso não sairia e encerrar de novo seria
 * recusado. A próxima gravação na montagem, ou o reenvio, refaz a referência.
 */
export async function sincronizarReferencia(store: ExpedienteStore, usuarioEmail: string, dia: Ymd, hoje: Ymd): Promise<void> {
  try {
    const semana = segundaDe(dia);
    const plano = await store.getSemana(usuarioEmail, semana);
    if (!plano?.referenciaEm || referenciaFixa(plano, hoje)) return;
    const metas = await store.listMetas({ usuarioEmail, desde: semana, ate: somarDias(semana, 7) });
    const itens = fotografarSemana(metas, hoje);
    if (mesmosItens(itens, plano.itens)) return;
    await store.salvarSemana({ ...plano, itens });
  } catch (e) {
    console.error("[expediente] falha ao sincronizar a referência do planejamento", e);
  }
}

/**
 * A cadeia de origem da meta dentro da semana dela (ver `origensNaSemana`): é o
 * que diz se a cópia reprogramada continua uma meta do plano.
 */
export async function origensDaMeta(store: ExpedienteStore, meta: Pick<Meta, "usuarioEmail" | "dia" | "origemId">): Promise<string[]> {
  if (!meta.origemId) return [];
  const semana = segundaDe(meta.dia);
  const metas = await store.listMetas({ usuarioEmail: meta.usuarioEmail, desde: semana, ate: somarDias(semana, 7) });
  return origensNaSemana(meta, metas);
}
