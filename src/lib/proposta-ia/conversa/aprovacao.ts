import { getOrcamentoStore } from "@/lib/orcamentos/store";
import type { Orcamento } from "@/lib/orcamentos/types";
import type { Conversa } from "./tipos";

/**
 * A aprovação (orçamento) da proposta desta conversa, se houver. Vale tanto o
 * envio pela conversa quanto o botão "Enviar p/ aprovação" de Propostas, que
 * cria o orçamento sem passar por aqui; por isso a busca também é pelo id da
 * proposta (a da conversa e a que foi para o configurador).
 */
export async function aprovacaoDaConversa(c: Pick<Conversa, "propostaId" | "estado">): Promise<Orcamento | null> {
  const propostas = new Set([c.propostaId, c.estado.configurador?.propostaId].filter((x): x is string => Boolean(x)));
  const enviado = c.estado.envio?.orcamentoId;
  if (!propostas.size && !enviado) return null;
  const lista = await getOrcamentoStore().list();
  return lista.find((o) => o.id === enviado || (o.propostaId && propostas.has(o.propostaId))) ?? null;
}

/** O que a conversa diz quando a proposta está em Aprovações e a pessoa quer ir para o configurador. */
/** A proposta foi montada no configurador e está em Aprovações. */
export const CONFIGURADOR_EM_APROVACOES =
  "A proposta foi montada no configurador e está em Aprovações: as alterações são feitas no configurador (o botão do painel leva até ele) e a revisão nova segue pela aprovação. Enquanto ela estiver em Aprovações, o rascunho do configurador não pode ser excluído.";

export const CONFIGURADOR_DEPOIS_DO_ENVIO =
  "A proposta já está em Aprovações: as alterações seguem aqui na conversa, como nova revisão. Para recomeçar no configurador, é preciso excluir antes a aprovação.";
