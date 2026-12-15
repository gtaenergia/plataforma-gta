import Anthropic from "@anthropic-ai/sdk";

/**
 * O que dizer à pessoa quando a API da Anthropic recusa ou falha. Decide-se
 * pelo tipo e pelo status do erro, nunca pelo texto da mensagem dele (que é
 * para gente ler e pode mudar).
 *
 * O administrador recebe também a mensagem original: é ele quem resolve chave,
 * crédito e limite, e sem ela teria de adivinhar.
 */
export function mensagemDoErro(e: unknown, admin: boolean): { status: number; mensagem: string } {
  const detalhe = admin && e instanceof Anthropic.APIError && e.message ? ` Detalhe para o administrador: ${e.message}` : "";

  // Antes de APIError: é uma subclasse dele.
  if (e instanceof Anthropic.APIConnectionError) {
    return { status: 502, mensagem: "Não foi possível falar com o serviço do assistente. Verifique a conexão e tente de novo." };
  }
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return { status: 503, mensagem: `O assistente está sem acesso ao serviço: a chave da API foi recusada. Avise um administrador.${detalhe}` };
  }
  if (e instanceof Anthropic.RateLimitError) {
    return { status: 429, mensagem: `O assistente atingiu o limite de uso do serviço. Tente de novo em alguns minutos.${detalhe}` };
  }
  if (e instanceof Anthropic.APIError) {
    // 402 = problema de cobrança (crédito do mês esgotado).
    if (e.status === 402) {
      return { status: 503, mensagem: `Os créditos do assistente acabaram neste mês. Ele volta quando os créditos forem renovados.${detalhe}` };
    }
    if (typeof e.status === "number" && e.status >= 500) {
      return { status: 503, mensagem: "O serviço do assistente está indisponível no momento. Tente de novo em instantes." };
    }
    return { status: 502, mensagem: `O assistente não conseguiu processar o pedido.${detalhe}` };
  }
  return { status: 500, mensagem: "O assistente falhou por um erro interno. Tente de novo." };
}
