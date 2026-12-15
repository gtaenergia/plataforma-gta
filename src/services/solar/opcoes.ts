/**
 * Estruturas de fixação atendidas (define o kit de fixação da lista de
 * materiais). Fica aqui, e não na tela, porque a leitura da fatura na
 * proposta com IA escolhe o telhado desta mesma lista.
 */
export const TIPOS_TELHADO = [
  "Colonial",
  "Telha metálica",
  "Telha",
  "Telha shingle",
  "Telha fibrocimento",
  "Laje",
  "Solo",
] as const;
