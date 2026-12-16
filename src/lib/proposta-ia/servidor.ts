import fs from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { renderDocx } from "@/lib/docx/generate";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA, type Proposta } from "@/lib/propostas/types";
import { getUsoStore } from "@/lib/assistente/uso-store";
import { getService } from "@/services/registry";
import { LIMITE_POR_HORA, ORIGEM_USO } from "./config";
import { lerDados, montarFormData, type DadosPropostaIa } from "./estado";

/** O cliente da API. A credencial vem do ambiente do servidor e nunca vai ao navegador. */
export function criarCliente(): Anthropic {
  // A redação pode levar mais de um minuto; a função da rota vai até 300 s.
  return new Anthropic({ maxRetries: 2, timeout: 240_000 });
}

/** A proposta, se existir e for uma proposta com IA. */
export async function carregarPropostaIa(id: string): Promise<Proposta | null> {
  const p = await getPropostaStore().get(id);
  return p && p.serviceKey === SERVICO_IA ? p : null;
}

/** O formData validado e os dados do molde do texto atual. Lança se o texto não estiver completo. */
function dadosDoMolde(dados: Partial<DadosPropostaIa>) {
  const servico = getService(SERVICO_IA)!;
  const formData = montarFormData(lerDados(dados as Record<string, unknown>) as DadosPropostaIa);
  const valido = servico.zodSchema.parse(formData);
  return { servico, valido, ...servico.map(valido) };
}

/**
 * A referência que o documento do texto atual leva, sem montar o .docx. É o que
 * a redação e a alteração gravam na proposta: montar o arquivo inteiro (e ler
 * as fotos das figuras do armazenamento) só para saber a referência seria
 * trabalho jogado fora, e uma foto fora do ar travaria a gravação do texto.
 */
export function referenciaDaProposta(dados: Partial<DadosPropostaIa>): string {
  const { data } = dadosDoMolde(dados);
  return String((data as Record<string, unknown>).referencia ?? "proposta");
}

/**
 * O .docx do texto atual, sem registrar nada no histórico (a prévia). As fotos
 * das figuras vêm dos anexos da conversa da proposta `propostaId`; sem ele, um
 * texto com figuras não monta (o erro diz por quê).
 */
export async function docxDaProposta(dados: Partial<DadosPropostaIa>, propostaId?: string): Promise<{ buffer: Buffer; referencia: string }> {
  const { servico, valido, data, patch } = dadosDoMolde(dados);
  const molde = fs.readFileSync(path.join(process.cwd(), servico.templateFile));
  let buffer = renderDocx(molde, data as Record<string, unknown>, patch);
  if (servico.posProcessar) {
    buffer = await servico.posProcessar(buffer, valido, {
      // Carregado só quando há foto a ler: as rotas que importam este módulo não precisam do armazenamento da conversa.
      lerImagem: propostaId ? async (anexoId) => (await import("./conversa/imagens")).lerImagemDoAnexo(propostaId, anexoId) : undefined,
    });
  }
  return { buffer, referencia: String((data as Record<string, unknown>).referencia ?? "proposta") };
}

/** Redações e alterações da pessoa na última hora. */
export async function passouDoLimite(email: string): Promise<boolean> {
  const umaHoraAtras = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  return (await getUsoStore(ORIGEM_USO).contarDesde(email, umaHoraAtras)) >= LIMITE_POR_HORA;
}

export const MENSAGEM_LIMITE = `Você atingiu o limite de ${LIMITE_POR_HORA} redações por hora. Tente de novo mais tarde.`;
export const NAO_CONFIGURADO = "A proposta com IA não está configurada neste ambiente.";

/** Serviço com configurador não vira texto livre: o preço (e, no Solar, a simulação) sai do configurador. */
export const USE_O_CONFIGURADOR =
  "Este serviço é montado no configurador próprio, que calcula o preço e, no Solar, a simulação de geração e os gráficos. Use “Levar para o configurador”.";

/**
 * O que dizer quando a API da Anthropic recusa ou falha. Decide-se pelo tipo e
 * pelo status do erro, nunca pelo texto dele. O administrador recebe também a
 * mensagem original: é ele quem resolve chave, crédito e limite.
 */
export function mensagemDoErro(e: unknown, admin: boolean): { status: number; mensagem: string } {
  const detalhe = admin && e instanceof Anthropic.APIError && e.message ? ` Detalhe para o administrador: ${e.message}` : "";

  // Antes de APIError: é uma subclasse dele.
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return { status: 504, mensagem: "A redação demorou mais que o esperado e foi interrompida. Tente de novo." };
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return { status: 502, mensagem: "Não foi possível falar com o serviço de redação. Verifique a conexão e tente de novo." };
  }
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return { status: 503, mensagem: `A redação está sem acesso ao serviço: a chave da API foi recusada. Avise um administrador.${detalhe}` };
  }
  if (e instanceof Anthropic.RateLimitError) {
    return { status: 429, mensagem: `O serviço de redação atingiu o limite de uso. Tente de novo em alguns minutos.${detalhe}` };
  }
  if (e instanceof Anthropic.NotFoundError) {
    // O caso conhecido: um anexo que expirou ou foi apagado no serviço.
    return { status: 422, mensagem: `Um dos anexos não está mais disponível. Remova-o e anexe o arquivo de novo.${detalhe}` };
  }
  if (e instanceof Anthropic.APIError) {
    // 402 = problema de cobrança (crédito do mês esgotado).
    if (e.status === 402) {
      return { status: 503, mensagem: `Os créditos da API acabaram neste mês. A redação volta quando os créditos forem renovados.${detalhe}` };
    }
    if (typeof e.status === "number" && e.status >= 500) {
      return { status: 503, mensagem: "O serviço de redação está indisponível no momento. Tente de novo em instantes." };
    }
    return { status: 502, mensagem: `O serviço de redação não conseguiu processar o pedido.${detalhe}` };
  }
  return { status: 500, mensagem: "A redação falhou por um erro interno. Tente de novo." };
}
