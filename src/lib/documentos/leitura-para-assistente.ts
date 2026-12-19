import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { headers } from "next/headers";
import { after } from "next/server";
import { PDFDocument } from "pdf-lib";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { getUsoStore } from "@/lib/assistente/uso-store";
import { lerConteudo } from "@/lib/arquivos/leitura";
import { getDocumentosStore } from "./documentos-store";
import type { Documento } from "./arquivos";
import { getLeiturasStore } from "./leituras-store";
import {
  CARACTERES_PARA_DESCREVER,
  ESQUEMA_DA_DESCRICAO,
  ESQUEMA_DA_IMAGEM,
  ESQUEMA_DAS_PAGINAS,
  INSTRUCOES_DA_LEITURA,
  MAX_CARACTERES_DO_DOCUMENTO,
  MAX_PAGINAS_DA_LEITURA,
  MAX_PAGINAS_SEM_CONTAGEM,
  MAX_PEDIDOS_DA_LEITURA_POR_DIA,
  MAX_TENTATIVAS_DE_LEITURA,
  PEDIDO_DA_IMAGEM,
  contextoDoDocumento,
  descricaoSemModelo,
  leituraNova,
  limparDescricao,
  pedidoDaDescricao,
  pedidoDasPaginas,
  type LeituraDoDocumento,
  type TrabalhoDaLeitura,
} from "./na-assistente";

/**
 * O trabalho de ler os documentos para a assistente (as regras estão em
 * `na-assistente.ts`). Roda depois da resposta (`after()` do Next), em fatias
 * que cabem numa função: um PDF longo é lido de algumas páginas por vez, e o
 * que falta continua na fatia seguinte — pedida pela própria fatia (rota
 * `/api/cron/leituras-documentos`) e, se esse pedido se perder, retomada na
 * próxima visita a Documentos, ao Conhecimento da assistente ou no cron diário.
 *
 * Decisão do dono (19/12/2026): PDF e imagem são lidos pelo Opus 5.5; os
 * formatos do Office e o texto são extraídos pela plataforma, e o modelo só
 * escreve a descrição de uma linha.
 */

export const MODELO_DA_LEITURA = "claude-opus-5-5";
/** Transcrever é tarefa direta: pouco raciocínio basta, e a leitura sai mais rápida. */
const ESFORCO_DA_LEITURA = "low";
const MAX_TOKENS_DAS_PAGINAS = 32_000;
const MAX_TOKENS_DA_DESCRICAO = 2_000;

/** Tempo máximo de um pedido ao modelo. Passou disso, o trecho tinha páginas demais. */
const TEMPO_DO_PEDIDO_MS = 150_000;
/** Um pedido novo só começa se ainda cabe inteiro na função (300 s, com folga). */
const ULTIMO_INICIO_MS = 110_000;
/** A reserva de quem lê: maior que a duração de uma função, para nunca vencer com ela ainda viva. */
const RESERVA_MS = 330_000;
/** A pausa depois de uma falha passageira, antes de tentar de novo. */
const PAUSA_APOS_FALHA_MS = 30_000;
/** Fatias encadeadas sem visita de ninguém; daí em diante, espera a próxima visita ou o cron. */
const MAX_CADEIA = 40;
const DIA_MS = 24 * 60 * 60 * 1000;

export type ClienteDaLeitura = Pick<Anthropic, "beta">;

export function criarClienteDaLeitura(): ClienteDaLeitura {
  // Uma nova tentativa da SDK para 429/5xx; o tempo de cada uma é contado à parte (TEMPO_DO_PEDIDO_MS).
  return new Anthropic({ maxRetries: 1, timeout: TEMPO_DO_PEDIDO_MS });
}

export const leituraHabilitada = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

export const resumoDosBytes = (bytes: Uint8Array) => crypto.createHash("sha256").update(bytes).digest("hex");

/**
 * A versão de uma leitura: o resumo dos bytes lidos e uma marca nova a cada
 * vez que o documento entra na fila. A marca é o que faz uma leitura em curso
 * parar quando alguém pede para ler de novo — mesmo com o mesmo arquivo.
 */
export const novaVersao = (resumo: string) => `${resumo}:${crypto.randomUUID().slice(0, 8)}`;
export const versaoDe = (versao: string) => versao.split(":")[0];

// ------------------------------------------------------------------ a fila

/**
 * Põe o documento (com o arquivo que acabou de chegar) na fila, do zero. O
 * mesmo arquivo enviado de novo não recomeça a leitura que há (ler de novo é
 * pelo administrador), a não ser que ela tenha falhado.
 */
export async function enfileirarDocumento(documentoId: string, bytes: Uint8Array): Promise<void> {
  const resumo = resumoDosBytes(bytes);
  const atual = await getLeiturasStore().obter(documentoId);
  if (atual && versaoDe(atual.versao) === resumo && atual.situacao !== "falhou") return;
  await getLeiturasStore().enfileirar(documentoId, novaVersao(resumo));
}

/**
 * Confere a fila com Documentos: documento sem leitura entra na fila (os que já
 * existiam antes da leitura, os manuais movidos da Ajuda), e leitura de
 * documento que não existe mais sai.
 */
export async function conferirFila(): Promise<void> {
  const [documentos, leituras] = await Promise.all([getDocumentosStore().list(), getLeiturasStore().listar()]);
  const ids = new Set(documentos.map((d) => d.id));
  const lidos = new Set(leituras.map((l) => l.documentoId));
  for (const d of documentos) if (!lidos.has(d.id)) await getLeiturasStore().criarSeNaoHouver(d.id);
  for (const l of leituras) {
    // As duas listas não são do mesmo instante: um documento enviado entre elas parece órfão. Confere antes de tirar.
    if (!ids.has(l.documentoId) && !(await getDocumentosStore().get(l.documentoId))) await getLeiturasStore().remover(l.documentoId);
  }
}

/**
 * Agenda o trabalho para depois da resposta: confere a fila e, havendo o que
 * ler, lê. Só dentro de um pedido (rota ou página). Nunca lança: uma falha
 * aqui não pode derrubar o envio de um documento nem a abertura de uma tela.
 */
export function agendarLeituras(opcoes: { origem?: string | null; cadeia?: number; conferir?: boolean } = {}): void {
  if (!leituraHabilitada()) return;
  try {
    after(async () => {
      try {
        if (opcoes.conferir !== false) await conferirFila();
        if (!(await getLeiturasStore().temPendente(new Date().toISOString()))) return;
        const cadeia = opcoes.cadeia ?? 0;
        await processarLeituras({ continuar: () => pedirContinuacao(opcoes.origem ?? null, cadeia) });
      } catch (e) {
        console.error("Documentos: a leitura para a assistente falhou —", e);
      }
    });
  } catch (e) {
    console.error("Documentos: a leitura para a assistente não foi agendada —", e);
  }
}

/**
 * Para onde a fatia pede a continuação. Em produção, o endereço de produção do
 * projeto (nunca um endereço tirado do pedido: o segredo do cron vai junto);
 * fora da Vercel, o da própria página aberta (desenvolvimento).
 */
export function origemDaContinuacao(origemDoPedido: string | null): string | null {
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  if (process.env.NODE_ENV !== "production" && origemDoPedido) return origemDoPedido;
  return null;
}

/** A origem da página pedida (só vale fora da Vercel, em desenvolvimento: ver `origemDaContinuacao`). */
export async function origemDaPagina(): Promise<string | null> {
  try {
    const h = await headers();
    const host = h.get("host");
    if (!host) return null;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
    return `${local ? "http" : "https"}://${host}`;
  } catch {
    return null;
  }
}

async function pedirContinuacao(origemDoPedido: string | null, cadeia: number): Promise<void> {
  if (cadeia >= MAX_CADEIA) return;
  const origem = origemDaContinuacao(origemDoPedido);
  const segredo = process.env.CRON_SECRET;
  if (!origem || (!segredo && process.env.NODE_ENV === "production")) return;
  try {
    await fetch(`${origem}/api/cron/leituras-documentos`, {
      method: "POST",
      headers: { ...(segredo ? { authorization: `Bearer ${segredo}` } : {}), "x-gta-cadeia": String(cadeia + 1) },
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    // Fica para a próxima visita a Documentos ou para o cron diário.
    console.error("Documentos: a continuação da leitura não foi pedida —", e);
  }
}

// ------------------------------------------------------------------ o trabalho

interface Contexto {
  cliente: ClienteDaLeitura;
  /** Até quando um pedido novo pode começar (ms desde a época). */
  ultimoInicio: number;
  agora: () => number;
  /** Se ainda cabe um pedido no teto do dia (`MAX_PEDIDOS_DA_LEITURA_POR_DIA`). */
  podePedir: () => Promise<boolean>;
  /** O teto do dia foi atingido nesta fatia: não pede continuação. */
  semOrcamento: boolean;
}

/**
 * Lê o que estiver na fila até o tempo da fatia acabar. Devolve quantas
 * leituras pegou e se ainda há trabalho; havendo, chama `continuar`.
 */
export async function processarLeituras(
  opcoes: {
    cliente?: ClienteDaLeitura;
    continuar?: () => Promise<void>;
    agora?: () => number;
    ultimoInicioMs?: number;
    pausaMs?: number;
    maxPedidosPorDia?: number;
  } = {},
): Promise<{ pegas: number; pendente: boolean }> {
  const agora = opcoes.agora ?? Date.now;
  const teto = opcoes.maxPedidosPorDia ?? MAX_PEDIDOS_DA_LEITURA_POR_DIA;
  const ctx: Contexto = {
    cliente: opcoes.cliente ?? criarClienteDaLeitura(),
    ultimoInicio: agora() + (opcoes.ultimoInicioMs ?? ULTIMO_INICIO_MS),
    agora,
    semOrcamento: false,
    podePedir: async () => {
      if (ctx.semOrcamento) return false;
      try {
        const { perguntas } = await getUsoStore("documentos").resumoDesde(new Date(ctx.agora() - DIA_MS).toISOString());
        if (perguntas < teto) return true;
        console.error(`Documentos: o teto de ${teto} pedidos de leitura em 24 horas foi atingido; o resto espera.`);
      } catch (e) {
        // Sem saber quanto já foi gasto, não gasta: tenta de novo na próxima fatia.
        console.error("Documentos: o uso da leitura não pôde ser conferido —", e);
      }
      ctx.semOrcamento = true;
      return false;
    },
  };
  const store = getLeiturasStore();
  let pegas = 0;
  let interrompida = false;
  while (ctx.agora() < ctx.ultimoInicio && (await ctx.podePedir())) {
    const l = await store.pegarPendente(new Date(ctx.agora()).toISOString(), new Date(ctx.agora() + RESERVA_MS).toISOString());
    if (!l) break;
    pegas++;
    const minha = { versao: l.versao };
    try {
      await lerUm(l, ctx, minha);
    } catch (e) {
      console.error(`Documentos: a leitura do documento ${l.documentoId} falhou —`, e);
      if (falhaGeral(e)) {
        // Sem crédito, chave recusada, limite de uso, API sobrecarregada ou sem rede: não é do documento.
        // A tentativa não conta, e a fatia para (sem continuação): a próxima visita ou o cron tentam de novo.
        await soltar(l.documentoId, minha.versao, true);
        interrompida = true;
        break;
      }
      // Falha do documento (resposta fora do formato, erro interno): solta a reserva e a tentativa fica contada.
      // Antes de pegar de novo, uma pausa: sem ela, uma instabilidade de um minuto gastaria todas as tentativas.
      await soltar(l.documentoId, minha.versao, false);
      const pausa = Math.min(opcoes.pausaMs ?? PAUSA_APOS_FALHA_MS, ctx.ultimoInicio - ctx.agora());
      if (pausa <= 0) break;
      await new Promise((r) => setTimeout(r, pausa));
    }
  }
  const pendente = await store.temPendente(new Date(ctx.agora()).toISOString());
  if (pendente && opcoes.continuar && !ctx.semOrcamento && !interrompida) await opcoes.continuar();
  return { pegas, pendente };
}

const trabalhoDe = ({ documentoId: _d, fora: _f, ...t }: LeituraDoDocumento): TrabalhoDaLeitura => t;

/**
 * Uma falha que não é do documento: vale para todos, e tentar o seguinte só
 * gastaria as tentativas dele também. Demora da resposta (o tempo do pedido
 * acabou) é do trecho do documento, e não entra aqui.
 */
export function falhaGeral(e: unknown): boolean {
  if (e instanceof FalhaDoRegistroDeUso) return true;
  if (e instanceof Anthropic.APIConnectionTimeoutError) return false;
  if (e instanceof Anthropic.APIConnectionError) return true;
  if (e instanceof Anthropic.APIError) {
    // O tipo vem no corpo do erro — também no que chega no meio da resposta, sem status.
    if (e.type && TIPOS_DE_FALHA_GERAL.has(e.type)) return true;
    if (e.status === 400) return /credit|crédito|billing/i.test(e.message);
    return e.status === 401 || e.status === 402 || e.status === 403 || e.status === 429 || e.status === 503 || e.status === 529;
  }
  return false;
}

const TIPOS_DE_FALHA_GERAL = new Set(["authentication_error", "billing_error", "permission_error", "rate_limit_error", "overloaded_error"]);

/** O uso não pôde ser registrado: sem o registro, o teto do dia não contaria o pedido, e ele não é feito. */
class FalhaDoRegistroDeUso extends Error {}

/**
 * Solta a reserva de quem falhou, sem mexer no resto — só se a leitura ainda é
 * a dele (a mesma versão): se o arquivo foi trocado ou o administrador pediu
 * para ler de novo, a reserva agora é de outra função, e fica com ela.
 */
async function soltar(documentoId: string, versao: string, devolverTentativa: boolean): Promise<void> {
  const atual = await getLeiturasStore().obter(documentoId);
  if (!atual || atual.versao !== versao || (atual.situacao !== "lendo" && atual.situacao !== "na_fila")) return;
  await getLeiturasStore().gravar(documentoId, versao, {
    ...trabalhoDe(atual),
    ocupadoAte: null,
    ...(devolverTentativa ? { tentativas: Math.max(0, atual.tentativas - 1) } : {}),
    atualizadoEm: new Date().toISOString(),
  });
}

/** `minha`: a versão em que esta função está lendo, mantida em dia para quem a chamou soltar a reserva. */
async function lerUm(pega: LeituraDoDocumento, ctx: Contexto, minha: { versao: string }): Promise<void> {
  const store = getLeiturasStore();
  const documentos = getDocumentosStore();
  const [doc, bytes] = await Promise.all([documentos.get(pega.documentoId), documentos.conteudo(pega.documentoId)]);
  if (!doc || !bytes) {
    await store.remover(pega.documentoId);
    return;
  }
  const resumo = resumoDosBytes(bytes);
  const agoraIso = () => new Date(ctx.agora()).toISOString();

  let l = pega;
  if (versaoDe(l.versao) !== resumo) {
    // Primeira leitura (o documento entrou sem a versão conferida) ou arquivo trocado sem passar pela fila: do zero, nesta versão.
    const zero: TrabalhoDaLeitura = {
      ...trabalhoDe(leituraNova(l.documentoId, novaVersao(resumo), agoraIso())),
      situacao: "lendo",
      ocupadoAte: l.ocupadoAte,
      tentativas: versaoDe(l.versao) ? 1 : l.tentativas,
    };
    if (!(await store.gravar(l.documentoId, l.versao, zero))) return;
    l = { ...l, ...zero };
    minha.versao = l.versao;
  }

  const gravar = async (t: Partial<TrabalhoDaLeitura>): Promise<boolean> => {
    const proximo = { ...trabalhoDe(l), ...t, atualizadoEm: agoraIso() };
    const ok = await store.gravar(l.documentoId, l.versao, proximo);
    if (ok) l = { ...l, ...proximo };
    return ok;
  };
  const pronta = (t: Partial<TrabalhoDaLeitura>) => gravar({ ...t, situacao: "pronta", motivo: "", tentativas: 0, ocupadoAte: null, lidoEm: agoraIso() });
  const falhou = (motivo: string) => gravar({ situacao: "falhou", motivo, ocupadoAte: null });

  if (l.tentativas > MAX_TENTATIVAS_DE_LEITURA) {
    await falhou("A leitura falhou depois de várias tentativas. Peça para ler de novo; se continuar, envie o arquivo em PDF.");
    return;
  }

  const leitura = await lerConteudo(doc.nomeArquivo, bytes, { maxCaracteres: MAX_CARACTERES_DO_DOCUMENTO });
  const ultimaTentativa = l.tentativas >= MAX_TENTATIVAS_DE_LEITURA;
  switch (leitura.tipo) {
    case "sem_leitura":
      await gravar({ situacao: "sem_leitura", motivo: leitura.motivo, conteudo: "", descricao: "", tentativas: 0, ocupadoAte: null });
      return;
    case "texto": {
      const conteudo = leitura.cortado
        ? `${leitura.texto}\n\n_[O documento continua, mas a leitura para a assistente vai só até aqui (${MAX_CARACTERES_DO_DOCUMENTO.toLocaleString("pt-BR")} caracteres).]_`
        : leitura.texto;
      let descricao: string | null = null;
      try {
        descricao = await descreverTexto(ctx.cliente, doc, conteudo.slice(0, CARACTERES_PARA_DESCREVER));
      } catch (e) {
        // O texto já está lido: na última tentativa, a descrição fica a de quem enviou.
        if (!ultimaTentativa) throw e;
      }
      await pronta({ conteudo, descricao: descricao || descricaoSemModelo(doc), paginas: 0, proximaPagina: 1 });
      return;
    }
    case "imagem": {
      const r = await pedir(ctx.cliente, doc, {
        blocos: [
          { type: "image", source: { type: "base64", media_type: leitura.mediaType, data: base64(bytes) } },
          { type: "text", text: PEDIDO_DA_IMAGEM },
        ],
        esquema: ESQUEMA_DA_IMAGEM,
        maxTokens: MAX_TOKENS_DAS_PAGINAS,
      });
      if (r.tipo === "recusa") {
        await gravar({ situacao: "sem_leitura", motivo: "A imagem não pôde ser lida.", tentativas: 0, ocupadoAte: null });
        return;
      }
      if (r.tipo === "cortada") throw new Error("a resposta da imagem não coube");
      const dados = r.dados as { descricao?: unknown; markdown?: unknown };
      await pronta({
        conteudo: textoOu(dados.markdown).trim(),
        descricao: limparDescricao(textoOu(dados.descricao)) || descricaoSemModelo(doc),
      });
      return;
    }
    case "pdf":
      await lerPdf(doc, bytes, ctx, () => l, gravar, pronta, falhou);
      return;
  }
}

/** O PDF de algumas páginas por vez, até acabar ou acabar o tempo da fatia. */
async function lerPdf(
  doc: Documento,
  bytes: Buffer,
  ctx: Contexto,
  atual: () => LeituraDoDocumento,
  gravar: (t: Partial<TrabalhoDaLeitura>) => Promise<boolean>,
  pronta: (t: Partial<TrabalhoDaLeitura>) => Promise<boolean>,
  falhou: (motivo: string) => Promise<boolean>,
): Promise<void> {
  const { pdf, paginas: contadas } = await abrirPdf(bytes);
  if (contadas && atual().paginas === 0 && !(await gravar({ paginas: contadas }))) return;
  /** O que se lê de um documento de `paginas` páginas, e o aviso quando passa do teto. */
  const limiteDe = (paginas: number) => Math.min(paginas, MAX_PAGINAS_DA_LEITURA);
  const avisoDoTeto = (paginas: number) =>
    paginas > MAX_PAGINAS_DA_LEITURA ? `\n\n_[O documento tem ${paginas} páginas; a leitura para a assistente vai até a página ${MAX_PAGINAS_DA_LEITURA}.]_` : "";

  let pedidos = 0;
  while (true) {
    const l = atual();
    if (ctx.agora() >= ctx.ultimoInicio || !(await ctx.podePedir())) {
      // O tempo da fatia (ou o teto do dia) acabou: solta a reserva, e a continuação (ou a próxima visita) retoma daqui.
      // Sem nenhum pedido nesta vez, a tentativa contada ao pegar não vale.
      await gravar({ ocupadoAte: null, ...(pedidos === 0 ? { tentativas: Math.max(0, l.tentativas - 1) } : {}) });
      return;
    }
    const total = l.paginas;
    // Sem a conta das páginas (nem da plataforma nem ainda do modelo), lê até o teto de quem não conta.
    const limite = total ? limiteDe(total) : MAX_PAGINAS_SEM_CONTAGEM;
    const de = l.proximaPagina;
    const ate = Math.min(limite, de + l.passo - 1);
    if (de > limite) {
      await pronta({ conteudo: `${l.conteudo}${avisoDoTeto(total)}`, descricao: l.descricao || descricaoSemModelo(doc) });
      return;
    }

    const recorte = pdf ? await paginasDoPdf(pdf, de, ate) : null;
    let r: Awaited<ReturnType<typeof pedir>>;
    pedidos++;
    try {
      r = await pedir(ctx.cliente, doc, {
        blocos: [
          {
            type: "document",
            source: { type: "base64", media_type: "application/pdf", data: base64(recorte ?? bytes) },
            title: doc.titulo,
            // O PDF inteiro vai em cada pedido: o cache faz os seguintes custarem um vigésimo.
            ...(recorte ? {} : { cache_control: { type: "ephemeral" as const } }),
          },
          { type: "text", text: pedidoDasPaginas(de, ate, total || null, Boolean(recorte)) },
        ],
        esquema: ESQUEMA_DAS_PAGINAS,
        maxTokens: MAX_TOKENS_DAS_PAGINAS,
      });
    } catch (e) {
      if (e instanceof Anthropic.APIConnectionTimeoutError) {
        r = { tipo: "cortada" };
      } else if (e instanceof Anthropic.BadRequestError && !falhaGeral(e)) {
        // (Falta de crédito também chega como 400: essa é passageira, e segue para as tentativas.)
        await falhou("O PDF não pôde ser aberto pela leitura: pode estar protegido por senha, danificado ou ter páginas demais. Envie uma versão sem senha ou dividida em partes.");
        return;
      } else {
        throw e;
      }
    }

    let markdown: string;
    let paginas = total;
    let descricao = "";
    if (r.tipo === "cortada") {
      const pedidas = ate - de + 1;
      if (pedidas > 1) {
        // Páginas demais para uma resposta: o próximo pedido leva metade das que foram. Conta como avanço
        // (são no máximo duas reduções): uma falha passageira depois não pode esgotar as tentativas antes da página só.
        if (!(await gravar({ passo: Math.max(1, Math.floor(pedidas / 2)), tentativas: 0 }))) return;
        continue;
      }
      markdown = `<!-- página ${de} -->\n_[A página ${de} não coube na leitura.]_`;
    } else if (r.tipo === "recusa") {
      markdown = `<!-- página ${de} -->\n_[${de === ate ? `A página ${de} não pôde ser lida` : `As páginas ${de} a ${ate} não puderam ser lidas`}.]_`;
    } else {
      const dados = r.dados as { paginas?: unknown; descricao?: unknown; markdown?: unknown };
      markdown = textoOu(dados.markdown).trim();
      descricao = limparDescricao(textoOu(dados.descricao));
      if (!paginas) {
        // Sem a conta da plataforma, vale a do modelo, com teto: ela vem de um texto que qualquer um envia.
        const informadas = Number.isInteger(dados.paginas) && (dados.paginas as number) > 0 ? (dados.paginas as number) : ate;
        paginas = Math.min(informadas, MAX_PAGINAS_SEM_CONTAGEM);
      }
      // Sem a conta da plataforma, um trecho vazio depois da primeira página é o fim do documento.
      if (!contadas && !markdown && de > 1) paginas = de - 1;
    }
    const limiteAgora = paginas ? limiteDe(paginas) : MAX_PAGINAS_SEM_CONTAGEM;
    const fim = Math.min(ate, limiteAgora);

    let conteudo = [l.conteudo, markdown].filter(Boolean).join("\n\n");
    let cheio = false;
    if (conteudo.length > MAX_CARACTERES_DO_DOCUMENTO) {
      conteudo = `${conteudo.slice(0, MAX_CARACTERES_DO_DOCUMENTO)}\n\n_[O documento continua, mas a leitura para a assistente vai só até aqui.]_`;
      cheio = true;
    }
    const avanco: Partial<TrabalhoDaLeitura> = {
      conteudo,
      descricao: l.descricao || descricao,
      paginas,
      proximaPagina: fim + 1,
      tentativas: 0,
    };
    if (cheio || fim >= limiteAgora) {
      await pronta({ ...avanco, conteudo: cheio ? conteudo : `${conteudo}${avisoDoTeto(paginas)}`, descricao: avanco.descricao || descricaoSemModelo(doc) });
      return;
    }
    if (!(await gravar(avanco))) return; // a versão mudou: o arquivo foi trocado no meio da leitura
  }
}

/**
 * As páginas do PDF e, quando dá para separá-las, o documento aberto. Protegido
 * por senha, as páginas contam (a árvore de páginas não é cifrada), mas
 * separadas sairiam ilegíveis: vai o arquivo inteiro.
 */
async function abrirPdf(bytes: Uint8Array): Promise<{ pdf: PDFDocument | null; paginas: number | null }> {
  try {
    const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const paginas = pdf.getPageCount();
    if (paginas === 0) return { pdf: null, paginas: null };
    return { pdf: pdf.isEncrypted ? null : pdf, paginas };
  } catch {
    return { pdf: null, paginas: null };
  }
}

/** Um PDF só com as páginas `de` a `ate` (contadas de 1). `null` se a separação falhar. */
async function paginasDoPdf(pdf: PDFDocument, de: number, ate: number): Promise<Uint8Array | null> {
  try {
    const novo = await PDFDocument.create();
    const indices = Array.from({ length: ate - de + 1 }, (_, i) => de - 1 + i).filter((i) => i < pdf.getPageCount());
    for (const pagina of await novo.copyPages(pdf, indices)) novo.addPage(pagina);
    return await novo.save();
  } catch {
    return null;
  }
}

async function descreverTexto(cliente: ClienteDaLeitura, doc: Documento, texto: string): Promise<string | null> {
  const r = await pedir(cliente, doc, {
    blocos: [{ type: "text", text: pedidoDaDescricao(texto) }],
    esquema: ESQUEMA_DA_DESCRICAO,
    maxTokens: MAX_TOKENS_DA_DESCRICAO,
  });
  if (r.tipo !== "ok") return null;
  return limparDescricao(textoOu((r.dados as { descricao?: unknown }).descricao)) || null;
}

// ------------------------------------------------------------------ o pedido ao modelo

type Bloco = Anthropic.Beta.Messages.BetaContentBlockParam;
type ResultadoDoPedido = { tipo: "ok"; dados: unknown } | { tipo: "recusa" } | { tipo: "cortada" };

async function pedir(
  cliente: ClienteDaLeitura,
  doc: Documento,
  p: { blocos: Bloco[]; esquema: object; maxTokens: number },
): Promise<ResultadoDoPedido> {
  const uso = getUsoStore("documentos");
  const registro = await uso.iniciar(doc.enviadoPor || "documentos").catch((e) => {
    throw new FalhaDoRegistroDeUso(`o uso da leitura não pôde ser registrado: ${e instanceof Error ? e.message : String(e)}`);
  });
  const tokens: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
  try {
    const resposta = await cliente.beta.messages
      .stream(
        {
          model: MODELO_DA_LEITURA,
          max_tokens: p.maxTokens,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          thinking: { type: "adaptive" },
          output_config: { effort: ESFORCO_DA_LEITURA, format: { type: "json_schema", schema: p.esquema as Record<string, unknown> } },
          system: [{ type: "text", text: INSTRUCOES_DA_LEITURA, cache_control: { type: "ephemeral" } }],
          messages: [{ role: "user", content: [{ type: "text", text: contextoDoDocumento(doc) }, ...p.blocos] }],
        },
        { signal: AbortSignal.timeout(TEMPO_DO_PEDIDO_MS) },
      )
      .finalMessage();
    tokens.entrada += resposta.usage.input_tokens ?? 0;
    tokens.saida += resposta.usage.output_tokens ?? 0;
    tokens.cacheLeitura += resposta.usage.cache_read_input_tokens ?? 0;
    tokens.cacheEscrita += resposta.usage.cache_creation_input_tokens ?? 0;

    if (resposta.stop_reason === "refusal") return { tipo: "recusa" };
    if (resposta.stop_reason === "max_tokens" || resposta.stop_reason === "model_context_window_exceeded") return { tipo: "cortada" };
    const texto = resposta.content
      .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    // Fora do formato: lança, e a leitura tenta de novo na próxima fatia.
    return { tipo: "ok", dados: JSON.parse(texto) };
  } catch (e) {
    // O tempo esgotado chega como aborto do sinal: vale como resposta que não coube no tempo.
    if (e instanceof Anthropic.APIUserAbortError || (e instanceof Error && e.name === "TimeoutError")) throw new Anthropic.APIConnectionTimeoutError();
    throw e;
  } finally {
    if (registro) await uso.concluir(registro, tokens, 1).catch(() => undefined);
  }
}

const base64 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64");
const textoOu = (v: unknown) => (typeof v === "string" ? v : "");
