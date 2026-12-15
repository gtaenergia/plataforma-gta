/**
 * A proposta com IA: a pessoa preenche o básico de qualquer proposta da GTA
 * (cliente, engenheiro, tipo de serviço, valor, prazo), descreve o trabalho e
 * anexa arquivos; o modelo redige objeto, escopo e condições gerais no molde
 * padrão dos serviços, e a pessoa revisa e pede alterações até aprovar. A
 * partir daí a proposta segue o fluxo de todas as outras (histórico, CRM,
 * aprovação).
 *
 * Fica DORMENTE até existir a chave da API da Anthropic no ambiente
 * (`ANTHROPIC_API_KEY`), a mesma do assistente: sem ela o card não aparece. A
 * chave mora só no servidor — o repositório é público e o navegador nunca a vê.
 */

/** A chave do serviço no registro, nas URLs e no histórico. */
export { SERVICO_IA as SERVICE_KEY } from "@/lib/propostas/types";

/**
 * Opus: o texto vai para o cliente, e é o padrão recomendado para redação.
 * Trocar por "claude-sonnet-5-5" corta o custo pela metade (ajustar também
 * `PRECO_POR_MILHAO`).
 */
export const MODELO = "claude-opus-5-5";

/** O padrão deste modelo, escrito aqui para não depender dele. */
export const ESFORCO = "medium" as const;

/** Teto de cada resposta. O raciocínio conta dentro dele; a proposta em si cabe em poucos mil. */
export const MAX_TOKENS = 32000;

/** Redações e alterações por pessoa, por hora — os créditos do mês são de todos. */
export const LIMITE_POR_HORA = 20;

/** Alterações por proposta. Cada uma reenvia a conversa inteira; acima disso, melhor recomeçar pelo formulário. */
export const MAX_ALTERACOES = 40;

/** Tamanho de um pedido de alteração e da descrição do formulário. */
export const MAX_CARACTERES_PEDIDO = 2000;
export const MAX_CARACTERES_DESCRICAO = 8000;

/**
 * Anexos: vão para a Files API da Anthropic e são citados pelo id em cada
 * pedido, sem reenviar o arquivo. O teto de 4 MB é o do corpo de uma função da
 * Vercel (~4,5 MB), o mesmo dos anexos da aprovação.
 */
export const ANEXO_MAX_BYTES = 4 * 1024 * 1024;
export const ANEXO_MAX_QTD = 10;
/** O arquivo some da Anthropic sozinho depois de 90 dias (o máximo permitido). */
export const ANEXO_VALIDADE_SEGUNDOS = 90 * 24 * 3600;

/** Origem das linhas no registro de uso compartilhado com o assistente. */
export const ORIGEM_USO = "proposta" as const;

/**
 * Preços por milhão de tokens (US$), para a ESTIMATIVA de gasto mostrada ao
 * administrador. A conta de verdade é a do Console da Anthropic.
 */
export const PRECO_POR_MILHAO = { entrada: 4, saida: 20, cacheLeitura: 0.2, cacheEscrita: 5 } as const;

/** Há credencial da API no ambiente do servidor. */
export function propostaIaHabilitada(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
