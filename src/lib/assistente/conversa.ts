import Anthropic from "@anthropic-ai/sdk";
import { diaEmSaoPaulo } from "@/lib/expediente/regras";
import type { ClienteDoAssistente } from "./cliente";
import { ESFORCO, MAX_RODADAS, MAX_TOKENS, MODELO, type UsoDeTokens } from "./config";
import { CartaoParaConfirmar, ErroDeConsulta, FERRAMENTAS, acharFerramenta, type CartaoDaAcao, type Quem } from "./ferramentas";
import { indiceDoConhecimento } from "./conhecimento";
import { getConhecimentoStore } from "./conhecimento-store";
import { documentosDaAssistente } from "@/lib/documentos/consulta-da-assistente";
import { indiceDosDocumentos } from "@/lib/documentos/na-assistente";
import { INSTRUCOES, contextoDoPedido } from "./prompt";

type MensagemApi = Anthropic.Beta.Messages.BetaMessageParam;
type Resposta = Anthropic.Beta.Messages.BetaMessage;
type Bloco = Anthropic.Beta.Messages.BetaContentBlock;
type BlocoParam = Anthropic.Beta.Messages.BetaContentBlockParam;
type PedidoDeConsulta = Anthropic.Beta.Messages.BetaToolUseBlock;
type ResultadoDeConsulta = Anthropic.Beta.Messages.BetaToolResultBlockParam;
type Uso = Anthropic.Beta.Messages.BetaUsage;
type TextoDeSistema = Anthropic.Beta.Messages.BetaTextBlockParam;

/**
 * Uma pergunta ao assistente, do começo ao fim: manda a conversa ao modelo,
 * executa as consultas que ele pedir (cada uma com a permissão de quem
 * pergunta) e devolve a resposta aos pedaços, conforme ela chega.
 *
 * O laço é escrito à mão, e não pelo "tool runner" da SDK, porque cada consulta
 * precisa de quem está perguntando, de um teto de rodadas e de avisar a tela do
 * que está sendo consultado.
 */

export interface MensagemDoChat {
  papel: "usuario" | "assistente";
  texto: string;
}

export type Evento =
  /** Mais um pedaço da resposta. */
  | { tipo: "texto"; texto: string }
  /** Uma consulta começou: a tela mostra o rótulo enquanto espera. */
  | { tipo: "consulta"; rotulo: string }
  /** Uma tarefa ou um contato preparado para a pessoa confirmar: a tela desenha o cartão. Nada foi gravado. */
  | { tipo: "cartao"; cartao: CartaoDaAcao }
  /** Os últimos `caracteres` da resposta não valem: a rodada foi refeita. */
  | { tipo: "descartar"; caracteres: number }
  | { tipo: "fim"; uso: UsoDeTokens; rodadas: number };

export const RESPOSTA_RECUSADA = "Não posso ajudar com esse pedido. Se for uma dúvida sobre a plataforma ou sobre os dados dela, reformule a pergunta.";
export const RESPOSTA_CORTADA = "\n\n(A resposta foi interrompida por ser longa demais. Peça um recorte menor, por exemplo um período ou uma pessoa.)";
export const RESPOSTA_SEM_FIM = "\n\nNão consegui concluir essa consulta. Tente uma pergunta mais específica.";

/**
 * A conversa como a API a recebe. Do histórico vai só o TEXTO de cada lado: as
 * consultas de perguntas anteriores não são reenviadas (o modelo consulta de
 * novo se precisar, com dados frescos), e por isso nenhum bloco de raciocínio
 * antigo volta à API — não há o que a conferência de histórico dela rejeitar.
 *
 * O histórico vem do navegador, então uma fala "do assistente" pode ter sido
 * forjada. Não importa: nenhuma permissão sai da conversa — cada consulta
 * confere quem está autenticado.
 */
function paraApi(historico: MensagemDoChat[]): MensagemApi[] {
  return historico.map((m) => ({ role: m.papel === "usuario" ? ("user" as const) : ("assistant" as const), content: m.texto }));
}

async function executar(bloco: PedidoDeConsulta, quem: Quem, agora: Date): Promise<{ resultado: ResultadoDeConsulta; cartao?: CartaoDaAcao }> {
  const erro = (content: string) => ({ resultado: { type: "tool_result", tool_use_id: bloco.id, is_error: true, content } as ResultadoDeConsulta });
  const ferramenta = acharFerramenta(bloco.name);
  if (!ferramenta) {
    return erro(`Não existe a ferramenta "${bloco.name}". As disponíveis são: ${FERRAMENTAS.map((f) => f.definicao.name).join(", ")}.`);
  }
  // A entrada chega sem conferência do servidor (`eager_input_streaming`): confere-se aqui antes de consultar.
  const entrada = ferramenta.esquema.safeParse(bloco.input ?? {});
  if (!entrada.success) {
    return erro(JSON.stringify({ INVALID_JSON: JSON.stringify(bloco.input ?? null), problemas: entrada.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }));
  }
  try {
    const resultado = await ferramenta.executar(entrada.data as never, quem, agora);
    // Uma ação devolve um cartão para a tela; o modelo lê só o aviso de que nada foi gravado.
    if (resultado instanceof CartaoParaConfirmar) {
      return { resultado: { type: "tool_result", tool_use_id: bloco.id, content: resultado.paraOModelo }, cartao: resultado.cartao };
    }
    // Texto (um arquivo da base de conhecimento) vai como está; o resto, em JSON.
    return { resultado: { type: "tool_result", tool_use_id: bloco.id, content: typeof resultado === "string" ? resultado : JSON.stringify(resultado) } };
  } catch (e) {
    if (e instanceof ErroDeConsulta) return erro(e.message);
    console.error(`Assistente: a consulta ${bloco.name} falhou —`, e);
    return erro("A consulta falhou por um erro interno da plataforma. Diga à pessoa que não foi possível consultar agora.");
  }
}

/**
 * Os tokens de uma resposta. Quando a API tentou mais de um modelo na mesma
 * chamada, o total de cima cobre só a tentativa que respondeu: a conta inteira
 * está em `usage.iterations`, uma entrada por tentativa.
 */
function somar(total: UsoDeTokens, uso: Uso): void {
  const partes = uso.iterations?.length ? uso.iterations : [uso];
  for (const p of partes) {
    total.entrada += p.input_tokens ?? 0;
    total.saida += p.output_tokens ?? 0;
    total.cacheLeitura += p.cache_read_input_tokens ?? 0;
    total.cacheEscrita += p.cache_creation_input_tokens ?? 0;
  }
}

/** Onde, no conteúdo, o modelo de reserva assumiu a resposta (-1 = não houve troca). */
function fronteiraDaTroca(conteudo: Bloco[]): number {
  return conteudo.map((b) => b.type as string).lastIndexOf("fallback");
}

/**
 * O turno do assistente como volta à API: inteiro e sem alteração, inclusive
 * os blocos de raciocínio — é o que ela exige. A exceção é a troca de modelo no
 * meio da resposta: do que veio ANTES da troca só o texto volta (o raciocínio e
 * os pedidos de consulta do modelo que recusou não valem), e o bloco que marca
 * a troca fica no lugar.
 */
function paraReenvio(conteudo: Bloco[]): BlocoParam[] {
  const fronteira = fronteiraDaTroca(conteudo);
  const blocos = fronteira < 0 ? conteudo : conteudo.filter((b, i) => i >= fronteira || b.type === "text");
  return blocos as BlocoParam[];
}

/**
 * O bloco com a lista da base de conhecimento e a dos documentos lidos, ou
 * `null` sem nenhum dos dois. Uma falha ao ler uma lista não derruba a
 * pergunta: a assistente responde sem ela (e a consulta avisa se a base
 * estiver fora do ar).
 */
async function indiceAtual(): Promise<string | null> {
  const [base, documentos] = await Promise.all([
    getConhecimentoStore()
      .indice()
      .then(indiceDoConhecimento)
      .catch((e) => {
        console.error("Assistente: a lista da base de conhecimento não foi lida —", e);
        return null;
      }),
    documentosDaAssistente()
      .then(indiceDosDocumentos)
      .catch((e) => {
        console.error("Assistente: a lista dos documentos não foi lida —", e);
        return null;
      }),
  ]);
  const blocos = [base, documentos].filter((b): b is string => Boolean(b));
  return blocos.length ? blocos.join("\n\n") : null;
}

export async function* responder(
  historico: MensagemDoChat[],
  quem: Quem,
  opcoes: { cliente: ClienteDoAssistente; agora?: Date; sinal?: AbortSignal },
): AsyncGenerator<Evento> {
  const agora = opcoes.agora ?? new Date();
  const mensagens = paraApi(historico);
  const uso: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };

  const indice = await indiceAtual();
  const system: TextoDeSistema[] = [
    // Ponto de cache: as ferramentas e as instruções, iguais para todos, são lidas do cache a um vigésimo do preço.
    { type: "text", text: INSTRUCOES, cache_control: { type: "ephemeral" } },
    // A lista da base de conhecimento, com ponto de cache próprio: muda só quando um administrador mexe na base,
    // e a mudança não derruba o cache das instruções, que vêm antes.
    ...(indice ? [{ type: "text" as const, text: indice, cache_control: { type: "ephemeral" as const } }] : []),
    // Depois dos pontos de cache, o que muda: a data e quem pergunta.
    {
      type: "text",
      text: contextoDoPedido({ hoje: diaEmSaoPaulo(agora.toISOString()), nome: quem.nome, admin: quem.admin, podeVerEquipe: quem.podeVerEquipe, verFinanceiro: quem.verFinanceiro }),
    },
  ];
  const tools = FERRAMENTAS.map((f) => f.definicao);

  let rodadas = 0;
  let falhasSeguidas = 0;

  while (true) {
    if (rodadas >= MAX_RODADAS) {
      yield { tipo: "texto", texto: RESPOSTA_SEM_FIM };
      break;
    }
    rodadas++;

    let emitido = 0;
    let mensagem: Resposta;
    try {
      const stream = opcoes.cliente.beta.messages.stream(
        {
          model: MODELO,
          max_tokens: MAX_TOKENS,
          // Se um filtro de segurança do modelo recusar o pedido, a API tenta o modelo de reserva na mesma chamada.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          thinking: { type: "adaptive" },
          output_config: { effort: ESFORCO },
          // Cache também do fim da conversa: a rodada seguinte relê o que esta já enviou.
          cache_control: { type: "ephemeral" },
          system,
          tools,
          messages: mensagens,
        },
        { signal: opcoes.sinal },
      );
      for await (const evento of stream) {
        if (evento.type === "content_block_delta" && evento.delta.type === "text_delta" && evento.delta.text) {
          emitido += evento.delta.text.length;
          yield { tipo: "texto", texto: evento.delta.text };
        }
      }
      mensagem = await stream.finalMessage();
      falhasSeguidas = 0;
    } catch (e) {
      // Erro da API (chave, crédito, limite, indisponibilidade) e cancelamento sobem para a rota.
      if (e instanceof Anthropic.APIError || opcoes.sinal?.aborted || ++falhasSeguidas > 2) throw e;
      // O resto é a entrada de uma consulta que chegou ilegível, ou a conexão que caiu no meio: refaz a rodada.
      if (emitido > 0) yield { tipo: "descartar", caracteres: emitido };
      rodadas--;
      continue;
    }

    somar(uso, mensagem.usage);

    // Uma recusa pode cortar um pedido de consulta ao meio: nada desta rodada é executado.
    if (mensagem.stop_reason === "refusal") {
      if (emitido > 0) yield { tipo: "descartar", caracteres: emitido };
      yield { tipo: "texto", texto: RESPOSTA_RECUSADA };
      break;
    }

    // Só valem os pedidos de consulta do modelo que de fato respondeu.
    const consultas = mensagem.content
      .slice(fronteiraDaTroca(mensagem.content) + 1)
      .filter((b): b is PedidoDeConsulta => b.type === "tool_use");

    if (mensagem.stop_reason === "max_tokens" || mensagem.stop_reason === "model_context_window_exceeded") {
      // Com o texto cortado, a entrada de uma consulta pode estar pela metade: não se executa.
      yield { tipo: "texto", texto: RESPOSTA_CORTADA };
      break;
    }

    if (mensagem.stop_reason === "pause_turn") {
      mensagens.push({ role: "assistant", content: paraReenvio(mensagem.content) });
      continue;
    }
    if (consultas.length === 0) break;

    mensagens.push({ role: "assistant", content: paraReenvio(mensagem.content) });
    const rotulos = [...new Set(consultas.map((c) => acharFerramenta(c.name)?.rotulo ?? "Consultando…"))];
    for (const rotulo of rotulos) yield { tipo: "consulta", rotulo };
    // Todas as consultas da rodada juntas, e os resultados numa mensagem só.
    const feitas = await Promise.all(consultas.map((c) => executar(c, quem, agora)));
    for (const f of feitas) if (f.cartao) yield { tipo: "cartao", cartao: f.cartao };
    mensagens.push({ role: "user", content: feitas.map((f) => f.resultado) });
  }

  yield { tipo: "fim", uso, rodadas };
}
