/**
 * Como cada configurador guarda o nº da referência e a validade: uns como
 * número, outros como o texto do campo. O que a plataforma grava em `dados`
 * tem de vir no formato da tela que o abre, senão o campo volta ao padrão (a
 * Mão de obra só aceita texto). Configurador novo entra numa das duas listas;
 * o teste cobra.
 *
 * Fica num arquivo leve porque o armazenamento das propostas também precisa
 * dele (o número reservado é gravado no formato da tela).
 */
export const COM_CAMPOS_NUMERICOS = ["solar", "projeto-subestacao", "carregador", "spda", "execucao-subestacao", "rede-mt", "qgbt"];
export const COM_CAMPOS_DE_TEXTO = ["projeto-bt", "mao-de-obra", "conexao", "laudo-inspecao", "analisador", "limpeza"];

/** O nº da referência no formato que a tela do serviço lê. */
export function seqNoFormato(serviceKey: string, seq: number): number | string {
  return COM_CAMPOS_DE_TEXTO.includes(serviceKey) ? String(seq) : seq;
}
