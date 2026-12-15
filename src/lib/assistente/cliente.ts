import Anthropic from "@anthropic-ai/sdk";

/**
 * O cliente da API da Anthropic. Lê a credencial do ambiente do servidor
 * (`ANTHROPIC_API_KEY`) — ela nunca é escrita no código nem vai ao navegador.
 *
 * Fica num arquivo só para os testes trocarem o cliente por um de mentira sem
 * tocar na rede.
 */
export function criarCliente(): Anthropic {
  // A SDK já tenta de novo o que vale a pena tentar (429, 5xx, queda de conexão).
  return new Anthropic({ maxRetries: 2, timeout: 50_000 });
}

export type ClienteDoAssistente = Pick<Anthropic, "beta">;
