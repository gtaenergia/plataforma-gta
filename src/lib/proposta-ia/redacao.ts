import Anthropic from "@anthropic-ai/sdk";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { ESFORCO, MAX_TOKENS, MODELO } from "./config";
import { respostaSchema, validarRascunho } from "./esquema";
import { totalDosItens, type AnexoProposta, type FormularioProposta, type MensagemConversa, type Rascunho } from "./estado";
import { ESQUEMA_RESPOSTA, INSTRUCOES, mensagemDeAlteracao, mensagemInicial, respostaParaHistorico } from "./prompt";

/**
 * Um pedido de redação ao modelo: o primeiro texto da proposta ou uma
 * alteração. Devolve o texto já conferido (formato, valor e o que não pode
 * aparecer no documento) ou o motivo de não ter saído.
 */

export type MensagemDaApi = Anthropic.Beta.Messages.BetaMessageParam;
type BlocoDaApi = Anthropic.Beta.Messages.BetaContentBlockParam;
export type Resposta = Anthropic.Beta.Messages.BetaMessage;

export type ClienteDaRedacao = Pick<Anthropic, "beta">;

export type ResultadoDaRedacao =
  | { ok: true; mensagem: string; rascunho: Rascunho; uso: UsoDeTokens; rodadas: number }
  | { ok: false; motivo: "recusa" | "cortada" | "invalida"; mensagem: string; uso: UsoDeTokens; rodadas: number };

/** Correções pedidas ao modelo quando a resposta não passa na conferência. */
const MAX_CORRECOES = 1;

export function somar(uso: UsoDeTokens, u: Resposta["usage"]) {
  uso.entrada += u.input_tokens ?? 0;
  uso.saida += u.output_tokens ?? 0;
  uso.cacheLeitura += u.cache_read_input_tokens ?? 0;
  uso.cacheEscrita += u.cache_creation_input_tokens ?? 0;
}

/** Os anexos como blocos do primeiro pedido: PDF como documento, imagem como imagem. */
export function blocosDosAnexos(f: { anexos: AnexoProposta[] }): BlocoDaApi[] {
  return f.anexos.map((a): BlocoDaApi =>
    a.tipo === "pdf"
      ? { type: "document", source: { type: "file", file_id: a.fileId }, title: a.nome }
      : { type: "image", source: { type: "file", file_id: a.fileId } },
  );
}

/**
 * A conversa como vai à API: o formulário (com os anexos), e depois cada
 * pedido de alteração e a proposta que voltou dele. As respostas voltam só
 * como texto (o raciocínio não é guardado), o que mantém o histórico sempre o
 * mesmo de um pedido para o outro — e lido do cache.
 */
export function montarMensagens(
  f: FormularioProposta,
  conversa: MensagemConversa[],
  pedido?: string,
  semArquivos = false,
  anexosDoPedido: AnexoProposta[] = [],
): MensagemDaApi[] {
  const arquivos = semArquivos ? [] : blocosDosAnexos(f);
  const mensagens: MensagemDaApi[] = [{ role: "user", content: [...arquivos, { type: "text", text: mensagemInicial(f) }] }];
  // Pedido sem arquivo continua texto puro: o histórico fica igual ao de antes e segue lido do cache.
  const doPedido = (texto: string, total: number, anexos: AnexoProposta[], comArquivos: boolean): string | BlocoDaApi[] => {
    const t = mensagemDeAlteracao(texto, total, anexos.map((a) => a.nome));
    return anexos.length && comArquivos ? [...blocosDosAnexos({ anexos }), { type: "text", text: t }] : t;
  };
  let ultimo: Rascunho | undefined;
  for (const m of conversa) {
    if (m.papel === "plataforma" && m.rascunho) {
      mensagens.push({ role: "assistant", content: respostaParaHistorico(m.texto, m.rascunho) });
      ultimo = m.rascunho;
    } else if (m.papel === "pessoa") {
      mensagens.push({ role: "user", content: doPedido(m.texto, ultimo ? totalDosItens(ultimo.itens) : f.valorTotal, m.anexos ?? [], !semArquivos) });
    }
  }
  if (pedido !== undefined) {
    // Os arquivos deste pedido acabaram de subir: vão sempre, mesmo quando os antigos já expiraram.
    mensagens.push({ role: "user", content: doPedido(pedido, ultimo ? totalDosItens(ultimo.itens) : f.valorTotal, anexosDoPedido, true) });
  }
  return mensagens;
}

export const textoDa = (r: Resposta) =>
  r.content
    .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");

/** Primeiro pedido: o valor do formulário é a lei. Se o modelo errar a soma, o item principal leva o total. */
function forcarTotal(r: Rascunho, total: number): Rascunho {
  if (Math.abs(totalDosItens(r.itens) - total) < 0.005) return r;
  return { ...r, itens: r.itens.map((it, i) => ({ ...it, valor: i === 0 ? total : 0 })) };
}

export async function redigir(opcoes: {
  cliente: ClienteDaRedacao;
  formulario: FormularioProposta;
  conversa: MensagemConversa[];
  /** Ausente = primeiro texto. */
  pedido?: string;
  /**
   * Não manda os arquivos já anexados (os nomes continuam no texto). Para
   * quando eles já expiraram no serviço: numa alteração, o texto vigente já
   * traz o que se tirou deles.
   */
  semArquivos?: boolean;
  /** Arquivos enviados junto com o pedido de alteração. */
  anexosDoPedido?: AnexoProposta[];
  sinal?: AbortSignal;
}): Promise<ResultadoDaRedacao> {
  const { formulario: f, pedido } = opcoes;
  const mensagens = montarMensagens(f, opcoes.conversa, pedido, opcoes.semArquivos, opcoes.anexosDoPedido);
  const uso: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
  let rodadas = 0;

  for (let correcoes = 0; ; correcoes++) {
    rodadas++;
    const stream = opcoes.cliente.beta.messages.stream(
      {
        model: MODELO,
        max_tokens: MAX_TOKENS,
        // Se um filtro de segurança do modelo recusar o pedido, a API tenta o modelo de reserva na mesma chamada.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        thinking: { type: "adaptive" },
        output_config: { effort: ESFORCO, format: { type: "json_schema", schema: ESQUEMA_RESPOSTA } },
        // As instruções são iguais em todo pedido; o fim da conversa também vai ao cache para a alteração seguinte.
        system: [{ type: "text", text: INSTRUCOES, cache_control: { type: "ephemeral" } }],
        cache_control: { type: "ephemeral" },
        messages: mensagens,
      },
      { signal: opcoes.sinal },
    );
    const resposta = await stream.finalMessage();
    somar(uso, resposta.usage);

    if (resposta.stop_reason === "refusal") {
      return { ok: false, motivo: "recusa", mensagem: "O pedido não pôde ser atendido. Reformule a descrição ou o pedido de alteração.", uso, rodadas };
    }
    if (resposta.stop_reason === "max_tokens" || resposta.stop_reason === "model_context_window_exceeded") {
      return { ok: false, motivo: "cortada", mensagem: "A redação ficou longa demais e foi interrompida. Tente de novo com um pedido mais objetivo.", uso, rodadas };
    }

    const texto = textoDa(resposta);
    let problemas: string[];
    try {
      const lido = respostaSchema.parse(JSON.parse(texto));
      const conferido = validarRascunho(lido.proposta);
      if (conferido.ok) {
        const rascunho = pedido === undefined ? forcarTotal(conferido.rascunho, f.valorTotal) : conferido.rascunho;
        return { ok: true, mensagem: lido.mensagem.trim() || "Proposta redigida.", rascunho, uso, rodadas };
      }
      problemas = conferido.problemas;
    } catch {
      problemas = ["a resposta não veio no formato pedido"];
    }

    if (correcoes >= MAX_CORRECOES) {
      return { ok: false, motivo: "invalida", mensagem: "Não foi possível redigir a proposta dentro do padrão. Tente de novo ou ajuste a descrição.", uso, rodadas };
    }
    // Uma chance de corrigir: a resposta volta como está, com o que precisa mudar.
    mensagens.push({ role: "assistant", content: texto || "{}" });
    mensagens.push({
      role: "user",
      content: `A proposta não pode ser aceita assim: ${problemas.join("; ")}. Devolva a proposta inteira corrigida, no mesmo formato.`,
    });
  }
}
