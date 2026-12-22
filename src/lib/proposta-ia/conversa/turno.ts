import Anthropic from "@anthropic-ai/sdk";
import { diaEmSaoPaulo } from "@/lib/expediente/regras";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { ESFORCO, MAX_TOKENS, MODELO } from "../config";
import { esquecerCopiasNaApi, garantirNaApi } from "./anexos";
import { aprovacaoDaConversa } from "./aprovacao";
import { FERRAMENTAS_DA_CONVERSA, Recusa, acharFerramenta, type ContextoDaFerramenta, type ResultadoDaFerramenta } from "./ferramentas";
import { INSTRUCOES_CONVERSA, contextoDaConversa, descricaoDoAnexo, nomeDoAnexoNoTexto } from "./prompt";
import { getConversasStore } from "./store";
import { anexoPublico, cartaoPublico, type AnexoGuardado, type CartaoPublico, type Conversa, type MensagemDaConversa } from "./tipos";

type MensagemApi = Anthropic.Beta.Messages.BetaMessageParam;
type Resposta = Anthropic.Beta.Messages.BetaMessage;
type Bloco = Anthropic.Beta.Messages.BetaContentBlock;
type BlocoParam = Anthropic.Beta.Messages.BetaContentBlockParam;
type PedidoDeFerramenta = Anthropic.Beta.Messages.BetaToolUseBlock;
type ResultadoApi = Anthropic.Beta.Messages.BetaToolResultBlockParam;
type TextoDeSistema = Anthropic.Beta.Messages.BetaTextBlockParam;
type Uso = Anthropic.Beta.Messages.BetaUsage;

/** O cliente da API como o turno o usa (o teste passa um de mentira). */
export type ClienteDaConversa = Pick<Anthropic, "beta" | "files">;

/**
 * Uma mensagem da conversa, do começo ao fim, no SERVIDOR:
 * 1. grava o que a pessoa escreveu (com os anexos);
 * 2. monta a conversa a partir do banco — nunca do navegador: a conversa é de
 *    todos, e ninguém reescreve o que os outros disseram;
 * 3. roda o modelo com as ferramentas, avisando a tela aos pedaços;
 * 4. grava a resposta ao fim, mesmo que a pessoa feche a aba no meio.
 *
 * A trava da conversa (uma resposta de cada vez) e o limite por pessoa ficam
 * na rota.
 */

export type EventoDoTurno =
  /** Uma mensagem gravada: a da pessoa no começo, a resposta no fim. */
  | { tipo: "mensagem"; mensagem: MensagemDaConversa }
  /** Mais um pedaço da resposta. */
  | { tipo: "texto"; texto: string }
  /** O que está sendo feito enquanto o texto não chega. */
  | { tipo: "consulta"; rotulo: string }
  /** Um cartão para a pessoa confirmar. */
  | { tipo: "cartao"; cartao: CartaoPublico }
  /** O documento mudou: a tela recarrega a prévia. */
  | { tipo: "documento"; versao: number; titulo: string }
  /** Os últimos `caracteres` da resposta não valem: a rodada foi refeita. */
  | { tipo: "descartar"; caracteres: number }
  | { tipo: "fim"; uso: UsoDeTokens; rodadas: number };

export const MAX_RODADAS = 10;
/** Não começa rodada nova depois disto: a função da rota vai até 300 s. */
export const TEMPO_DO_TURNO_MS = 220_000;
/** Quantas mensagens antigas voltam ao modelo (o estado da proposta vai inteiro no contexto). */
export const MAX_MENSAGENS_NO_HISTORICO = 80;
/** Imagens e PDFs que voltam ao modelo: os mais recentes. Os outros aparecem só pelo nome. */
const MAX_IMAGENS = 20;
const MAX_PDFS = 10;

export const RESPOSTA_RECUSADA = "Não posso ajudar com esse pedido. Se for sobre a proposta, reformule o pedido.";
const RESPOSTA_CORTADA = "\n\n(A resposta foi interrompida por ser longa demais. Peça uma parte de cada vez.)";
const RESPOSTA_SEM_FIM = "\n\nParei aqui para não demorar demais. Peça para continuar de onde parei.";
const RESPOSTA_INTERROMPIDA = "\n\n(Resposta interrompida.)";

function somar(total: UsoDeTokens, uso: Uso): void {
  const partes = uso.iterations?.length ? uso.iterations : [uso];
  for (const p of partes) {
    total.entrada += p.input_tokens ?? 0;
    total.saida += p.output_tokens ?? 0;
    total.cacheLeitura += p.cache_read_input_tokens ?? 0;
    total.cacheEscrita += p.cache_creation_input_tokens ?? 0;
  }
}

/** Onde o modelo de reserva assumiu a resposta (-1 = não houve troca). */
function fronteiraDaTroca(conteudo: Bloco[]): number {
  return conteudo.map((b) => b.type as string).lastIndexOf("fallback");
}

/** O turno como volta à API: inteiro; depois de uma troca de modelo, do que veio antes só o texto. */
function paraReenvio(conteudo: Bloco[]): BlocoParam[] {
  const f = fronteiraDaTroca(conteudo);
  return (f < 0 ? conteudo : conteudo.filter((b, i) => i >= f || b.type === "text")) as BlocoParam[];
}

/**
 * Os blocos dos anexos de uma mensagem. PDF e imagem vão pela Files API (a
 * cópia é refeita a partir do original quando some); texto extraído vai como
 * documento de texto; o que não se lê vai só pelo nome, com o motivo.
 */
async function blocosDosAnexos(ids: string[], porId: Map<string, AnexoGuardado>, incluir: Set<string>, cliente: ClienteDaConversa): Promise<BlocoParam[]> {
  const blocos: BlocoParam[] = [];
  for (const id of ids) {
    const a = porId.get(id);
    if (!a) continue;
    const nome = nomeDoAnexoNoTexto(a);
    if (a.leitura === "texto" && a.texto) {
      blocos.push({ type: "document", source: { type: "text", media_type: "text/plain", data: a.texto }, title: nome });
      continue;
    }
    if ((a.leitura === "pdf" || a.leitura === "imagem") && incluir.has(a.id)) {
      if (a.semOriginal && !a.fileId) {
        blocos.push({ type: "text", text: `[Anexo antigo "${nome}": o arquivo não está mais disponível para leitura.]` });
        continue;
      }
      const fileId = await garantirNaApi(a, cliente);
      blocos.push(
        a.leitura === "pdf"
          ? { type: "document", source: { type: "file", file_id: fileId }, title: nome }
          : { type: "image", source: { type: "file", file_id: fileId } },
      );
      continue;
    }
    const motivo = a.leitura === "sem_leitura" ? descricaoDoAnexo(a) : "arquivo anterior, fora da janela de leitura desta mensagem";
    blocos.push({ type: "text", text: `[Anexo "${nome}" — ${motivo}]` });
  }
  return blocos;
}

/** A conversa como a API a recebe, montada do banco. */
export async function montarHistorico(mensagens: MensagemDaConversa[], anexos: AnexoGuardado[], cliente: ClienteDaConversa): Promise<MensagemApi[]> {
  const janela = mensagens.slice(-MAX_MENSAGENS_NO_HISTORICO);
  const porId = new Map(anexos.map((a) => [a.id, a]));
  // Os anexos lidos de verdade: os mais recentes de cada tipo.
  const citados = janela.flatMap((m) => m.anexos).map((id) => porId.get(id)).filter((a): a is AnexoGuardado => Boolean(a));
  const incluir = new Set([
    ...citados.filter((a) => a.leitura === "imagem").slice(-MAX_IMAGENS).map((a) => a.id),
    ...citados.filter((a) => a.leitura === "pdf").slice(-MAX_PDFS).map((a) => a.id),
  ]);
  const saida: MensagemApi[] = [];
  for (const m of janela) {
    if (m.papel === "plataforma") {
      if (m.texto.trim()) saida.push({ role: "assistant", content: m.texto });
      continue;
    }
    if (m.papel === "registro") {
      saida.push({ role: "user", content: `[Registro da conversa: ${m.texto}]` });
      continue;
    }
    const arquivos = await blocosDosAnexos(m.anexos, porId, incluir, cliente);
    const texto = `[${m.autorNome}]: ${m.texto || "(enviou arquivos)"}`;
    saida.push({ role: "user", content: arquivos.length ? [...arquivos, { type: "text", text: texto }] : texto });
  }
  // A API quer começar pela pessoa.
  while (saida.length && saida[0].role !== "user") saida.shift();
  return saida;
}

async function executar(bloco: PedidoDeFerramenta, ctx: ContextoDaFerramenta): Promise<{ resultado: ResultadoApi; efeito?: ResultadoDaFerramenta }> {
  const erro = (content: string) => ({ resultado: { type: "tool_result", tool_use_id: bloco.id, is_error: true, content } as ResultadoApi });
  const f = acharFerramenta(bloco.name);
  if (!f) return erro(`Não existe a ferramenta "${bloco.name}". As disponíveis são: ${FERRAMENTAS_DA_CONVERSA.map((x) => x.definicao.name).join(", ")}.`);
  // A entrada chega sem conferência do servidor (`eager_input_streaming`): confere-se aqui.
  const entrada = f.esquema.safeParse(bloco.input ?? {});
  if (!entrada.success) {
    return erro(JSON.stringify({ INVALID_JSON: JSON.stringify(bloco.input ?? null), problemas: entrada.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) }));
  }
  try {
    const r = await f.executar(entrada.data as never, ctx);
    return { resultado: { type: "tool_result", tool_use_id: bloco.id, content: r.paraOModelo }, efeito: r };
  } catch (e) {
    if (e instanceof Recusa) return erro(e.message);
    console.error(`Proposta em conversa: a ferramenta ${bloco.name} falhou —`, e);
    return erro("A ação falhou por um erro interno da plataforma. Diga à pessoa que não foi possível agora e para tentar de novo.");
  }
}

/**
 * O laço com o modelo. Recebe a conversa já montada e devolve os eventos;
 * quem chama grava a resposta. Os erros da API sobem (a rota traduz).
 */
async function* laco(p: {
  cliente: ClienteDaConversa;
  system: TextoDeSistema[];
  mensagens: MensagemApi[];
  ctx: ContextoDaFerramenta;
  sinal?: AbortSignal;
  inicio: number;
  uso: UsoDeTokens;
}): AsyncGenerator<EventoDoTurno, number> {
  const tools = FERRAMENTAS_DA_CONVERSA.map((f) => f.definicao);
  let rodadas = 0;
  let falhasSeguidas = 0;
  while (true) {
    if (rodadas >= MAX_RODADAS || Date.now() - p.inicio > TEMPO_DO_TURNO_MS) {
      yield { tipo: "texto", texto: RESPOSTA_SEM_FIM };
      return rodadas;
    }
    rodadas++;
    let emitido = 0;
    let mensagem: Resposta;
    try {
      const stream = p.cliente.beta.messages.stream(
        {
          model: MODELO,
          max_tokens: MAX_TOKENS,
          // Se um filtro de segurança do modelo recusar o pedido, a API tenta o modelo de reserva na mesma chamada.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          thinking: { type: "adaptive" },
          output_config: { effort: ESFORCO },
          cache_control: { type: "ephemeral" },
          system: p.system,
          tools,
          messages: p.mensagens,
        },
        { signal: p.sinal },
      );
      for await (const ev of stream) {
        if (ev.type === "content_block_delta" && ev.delta.type === "text_delta" && ev.delta.text) {
          emitido += ev.delta.text.length;
          yield { tipo: "texto", texto: ev.delta.text };
        }
      }
      mensagem = await stream.finalMessage();
      falhasSeguidas = 0;
    } catch (e) {
      if (e instanceof Anthropic.APIError || p.sinal?.aborted || ++falhasSeguidas > 2) throw e;
      // Entrada de ferramenta ilegível ou conexão que caiu no meio: refaz a rodada.
      if (emitido > 0) yield { tipo: "descartar", caracteres: emitido };
      rodadas--;
      continue;
    }
    somar(p.uso, mensagem.usage);

    if (mensagem.stop_reason === "refusal") {
      if (emitido > 0) yield { tipo: "descartar", caracteres: emitido };
      yield { tipo: "texto", texto: RESPOSTA_RECUSADA };
      return rodadas;
    }
    const pedidos = mensagem.content.slice(fronteiraDaTroca(mensagem.content) + 1).filter((b): b is PedidoDeFerramenta => b.type === "tool_use");
    if (mensagem.stop_reason === "max_tokens" || mensagem.stop_reason === "model_context_window_exceeded") {
      // Com o texto cortado, a entrada de uma ferramenta pode estar pela metade: nada é executado.
      yield { tipo: "texto", texto: RESPOSTA_CORTADA };
      return rodadas;
    }
    if (mensagem.stop_reason === "pause_turn") {
      p.mensagens.push({ role: "assistant", content: paraReenvio(mensagem.content) });
      continue;
    }
    if (pedidos.length === 0) return rodadas;

    p.mensagens.push({ role: "assistant", content: paraReenvio(mensagem.content) });
    for (const rotulo of new Set(pedidos.map((c) => acharFerramenta(c.name)?.rotulo ?? "Trabalhando na proposta…"))) yield { tipo: "consulta", rotulo };
    // Uma de cada vez: as ferramentas mexem no mesmo estado da proposta.
    const feitos: ResultadoApi[] = [];
    for (const pedido of pedidos) {
      const r = await executar(pedido, p.ctx);
      feitos.push(r.resultado);
      if (r.efeito?.cartao) yield { tipo: "cartao", cartao: cartaoPublico(r.efeito.cartao) };
      if (r.efeito?.documento) yield { tipo: "documento", versao: r.efeito.documento, titulo: p.ctx.conversa.titulo };
    }
    p.mensagens.push({ role: "user", content: feitos });
  }
}

/** O nome que vai no registro de quem fala: o da sessão. */
export interface QuemEscreve {
  email: string;
  nome: string;
}

export async function* turno(p: {
  conversaId: string;
  quem: QuemEscreve;
  texto: string;
  anexos: string[];
  cliente: ClienteDaConversa;
  sinal?: AbortSignal;
  agora?: Date;
}): AsyncGenerator<EventoDoTurno> {
  const store = getConversasStore();
  const agora = p.agora ?? new Date();
  const hoje = diaEmSaoPaulo(agora.toISOString());
  const conversa = await store.get(p.conversaId);
  if (!conversa) throw new Error("Conversa não encontrada.");
  // O relógio de verdade conta o tempo do turno (`agora` pode ser fixado nos testes).
  const inicio = Date.now();

  const daPessoa = await store.acrescentar(conversa.id, {
    papel: "pessoa",
    autorEmail: p.quem.email,
    autorNome: p.quem.nome,
    texto: p.texto,
    anexos: p.anexos,
    cartoes: [],
  });
  yield { tipo: "mensagem", mensagem: daPessoa };

  const ctx: ContextoDaFerramenta = {
    conversa,
    anexos: await store.anexos(conversa.id),
    quem: p.quem,
    hoje,
    async salvar(estado, propostaId) {
      const salva = await store.salvarEstado(conversa.id, estado, propostaId);
      if (salva) {
        ctx.conversa.titulo = salva.titulo;
        ctx.conversa.estado = salva.estado;
        if (salva.propostaId) ctx.conversa.propostaId = salva.propostaId;
      }
    },
  };

  const uso: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
  let texto = "";
  const cartoes: string[] = [];
  let versao: number | undefined;
  let rodadas = 0;
  let interrompida = false;

  try {
    // A aprovação de qualquer origem: o envio pela conversa ou o botão de Propostas (o caminho comum do configurador).
    const orcamento = await aprovacaoDaConversa(conversa);
    const historico = await store.mensagens(conversa.id);
    const system: TextoDeSistema[] = [
      // Ponto de cache: instruções e ferramentas, iguais em toda conversa.
      { type: "text", text: INSTRUCOES_CONVERSA, cache_control: { type: "ephemeral" } },
      // Depois do cache, o que muda a cada mensagem: a data, quem escreve e o estado da proposta.
      { type: "text", text: contextoDaConversa({ conversa: ctx.conversa, anexos: ctx.anexos, hoje, quem: p.quem, orcamento: orcamento ? { estacao: orcamento.estacao, referencia: orcamento.referencia } : null }) },
    ];
    let tentouRecuperarArquivos = false;
    while (true) {
      const mensagens = await montarHistorico(historico, ctx.anexos, p.cliente);
      try {
        const gerador = laco({ cliente: p.cliente, system, mensagens, ctx, sinal: p.sinal, inicio, uso });
        let passo = await gerador.next();
        while (!passo.done) {
          const ev = passo.value;
          if (ev.tipo === "texto") texto += ev.texto;
          else if (ev.tipo === "descartar") texto = texto.slice(0, Math.max(0, texto.length - ev.caracteres));
          else if (ev.tipo === "cartao") cartoes.push(ev.cartao.id);
          else if (ev.tipo === "documento") versao = ev.versao;
          yield ev;
          passo = await gerador.next();
        }
        rodadas += passo.value;
        break;
      } catch (e) {
        // Uma cópia de anexo venceu na Files API: reenvia a partir do original e tenta de novo, uma vez.
        if (e instanceof Anthropic.NotFoundError && !tentouRecuperarArquivos && !p.sinal?.aborted && texto === "") {
          tentouRecuperarArquivos = true;
          await esquecerCopiasNaApi(conversa.id);
          ctx.anexos = await store.anexos(conversa.id);
          continue;
        }
        throw e;
      }
    }
  } catch (e) {
    interrompida = true;
    throw e;
  } finally {
    // A resposta fica gravada mesmo se a pessoa fechou a aba ou a API falhou no meio.
    if (texto.trim() || cartoes.length || versao !== undefined) {
      const final = await store
        .acrescentar(conversa.id, {
          papel: "plataforma",
          autorEmail: "",
          autorNome: "Plataforma",
          texto: (texto.trim() || (versao !== undefined ? "Documento atualizado." : "")) + (interrompida && texto.trim() ? RESPOSTA_INTERROMPIDA : ""),
          anexos: [],
          cartoes,
          ...(versao !== undefined ? { documentoVersao: versao } : {}),
        })
        .catch((err) => {
          console.error("Proposta em conversa: a resposta não foi gravada —", err);
          return null;
        });
      if (final && !interrompida) yield { tipo: "mensagem", mensagem: final };
    }
  }
  yield { tipo: "fim", uso, rodadas };
}

/** O que a tela recebe de uma conversa: tudo, menos o que é só do servidor. */
export async function conversaParaATela(c: Conversa) {
  const store = getConversasStore();
  const [mensagens, cartoes, anexos] = await Promise.all([store.mensagens(c.id), store.cartoes(c.id), store.anexos(c.id)]);
  return { mensagens, cartoes: cartoes.map(cartaoPublico), anexos: anexos.map(anexoPublico) };
}
