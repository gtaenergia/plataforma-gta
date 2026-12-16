import { parseNumber } from "@/lib/format";

/**
 * O rascunho reaberto traz um preço que alguém escolheu?
 *
 * Os configuradores sugerem o preço até a pessoa mexer no campo
 * (`precoTocado`). Ao reabrir por `?proposta=ID`, só um preço salvo deve
 * travar a sugestão: o rascunho criado pela Proposta com IA
 * (a conversa da proposta, ao abrir o configurador) ou pelo CRM (`/api/crm/montar-proposta`)
 * chega sem o campo, e o formulário inicial de alguns configuradores traz
 * "0" — nos dois casos o configurador precisa aplicar o sugerido.
 *
 * Zero conta como vazio: nenhum configurador gera proposta com preço zero.
 * Com mais de um campo (Rede MT: projeto e execução), basta um preenchido.
 *
 * Sem preço salvo, o configurador também pede um novo cálculo (`recalcNonce`):
 * o cálculo disparado na abertura da tela pode chegar ANTES do rascunho, e a
 * carga do rascunho apagaria o sugerido sem nada que o reaplicasse.
 */
export function precoInformado(...valores: unknown[]): boolean {
  return valores.some((v) => parseNumber(v) > 0);
}
