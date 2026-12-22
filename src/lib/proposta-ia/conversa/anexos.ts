import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Anthropic, { toFile } from "@anthropic-ai/sdk";
import { lerConteudo, tipoDoArquivo } from "@/lib/arquivos/leitura";
import { ANEXO_VALIDADE_SEGUNDOS } from "../config";
import { getConversasStore } from "./store";
import { MAX_ANEXOS_POR_CONVERSA, type AnexoGuardado, type LeituraDoAnexo } from "./tipos";

/**
 * Os arquivos da conversa. Todo arquivo é GUARDADO (qualquer tipo, até 25 MB):
 * a conversa é de todos e volta outro dia, então o original precisa existir
 * na plataforma — a Files API da Anthropic não devolve arquivo enviado e
 * apaga em 90 dias.
 *
 * - Original: Vercel Blob em `propostas/<conversaId>/…` (sufixo aleatório;
 *   o endereço nunca sai do servidor) ou data/uploads/propostas/ no
 *   desenvolvimento.
 * - Leitura: PDF e imagem vão ao modelo pela Files API (a cópia lá é só um
 *   cache: some, é refeita a partir do original); Word, Excel, ZIP e afins
 *   viram texto aqui (lib/arquivos/leitura.ts); o resto fica "guardado, sem
 *   leitura" e o modelo sabe disso, para pedir um PDF em vez de inventar.
 */

const usaBlob = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const pastaLocal = () => path.join(process.cwd(), "data", "uploads");
export const PREFIXO_BLOB = (conversaId: string) => `propostas/${conversaId}/`;

const nomeNoCaminho = (nome: string) =>
  nome.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\w.-]+/g, "_").slice(-80) || "arquivo";

/** O nome que a pessoa vê e baixa: sem caminho e sem caracteres que o Windows recusa. */
export function nomeDoAnexo(enviado: string): string {
  const base = (enviado.split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(-150);
  return base || "arquivo";
}

/** Grava o original. Devolve onde ficou. */
export async function salvarOriginal(conversaId: string, anexoId: string, nome: string, contentType: string, bytes: Buffer): Promise<{ url: string; blob: boolean }> {
  const chave = `${PREFIXO_BLOB(conversaId)}${anexoId}-${nomeNoCaminho(nome)}`;
  if (usaBlob()) {
    const { put } = await import("@vercel/blob");
    const r = await put(chave, bytes, { access: "public", addRandomSuffix: true, contentType });
    return { url: r.url, blob: true };
  }
  const destino = path.join(pastaLocal(), chave);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, bytes);
  return { url: chave, blob: false };
}

/** O original inteiro, em memória (até 25 MB). */
export async function lerOriginal(a: Pick<AnexoGuardado, "url" | "blob" | "semOriginal">): Promise<Buffer> {
  if (a.semOriginal || !a.url) throw new Error("Este arquivo não foi guardado na plataforma.");
  if (a.blob) {
    const r = await fetch(a.url);
    if (!r.ok) throw new Error(`Falha ao ler o arquivo (HTTP ${r.status})`);
    return Buffer.from(await r.arrayBuffer());
  }
  return fs.promises.readFile(path.join(pastaLocal(), a.url));
}

/** O original como stream, para o download não carregar 25 MB numa resposta só. */
export async function abrirOriginal(a: Pick<AnexoGuardado, "url" | "blob" | "semOriginal">): Promise<ReadableStream<Uint8Array>> {
  if (a.semOriginal || !a.url) throw new Error("Este arquivo não foi guardado na plataforma.");
  if (a.blob) {
    const r = await fetch(a.url);
    if (!r.ok || !r.body) throw new Error(`Falha ao ler o arquivo (HTTP ${r.status})`);
    return r.body;
  }
  const bytes = await fs.promises.readFile(path.join(pastaLocal(), a.url));
  return new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(bytes));
      c.close();
    },
  });
}

/**
 * O endereço que o envio direto do navegador gravou é mesmo desta conversa, no
 * nosso armazenamento? O nome da nossa loja vem do próprio token
 * (`vercel_blob_rw_<loja>_…`): qualquer pessoa pode ter uma loja no mesmo
 * domínio da Vercel e trocar o arquivo depois de conferido.
 */
export function enderecoDaConversa(url: string, conversaId: string): boolean {
  try {
    const u = new URL(url);
    const loja = (process.env.BLOB_READ_WRITE_TOKEN ?? "").split("_")[3]?.toLowerCase();
    return !!loja && u.protocol === "https:" && u.host === `${loja}.public.blob.vercel-storage.com` && decodeURIComponent(u.pathname).startsWith(`/${PREFIXO_BLOB(conversaId)}`);
  } catch {
    return false;
  }
}

/** A conversa chegou ao máximo de anexos. */
export class ConversaCheia extends Error {
  constructor() {
    super(`A conversa já tem ${MAX_ANEXOS_POR_CONVERSA} anexos, o máximo.`);
  }
}

/**
 * Lê o arquivo, decide como o modelo o recebe e registra o anexo. O original
 * já deve estar guardado (`onde`); o que não couber na conversa (ConversaCheia)
 * sai do armazenamento junto com ela.
 */
export async function registrarAnexo(p: {
  conversaId: string;
  id?: string;
  nome: string;
  bytes: Buffer;
  onde: { url: string; blob: boolean };
  quem: { email: string; nome: string };
}): Promise<AnexoGuardado> {
  const nome = nomeDoAnexo(p.nome);
  const tipo = tipoDoArquivo(nome, p.bytes);
  const leitura = await lerConteudo(nome, p.bytes);
  let modo: LeituraDoAnexo;
  let descricao: string;
  let texto: string | undefined;
  let mediaType: string | undefined;
  switch (leitura.tipo) {
    case "pdf":
      modo = "pdf";
      descricao = "PDF";
      break;
    case "imagem":
      modo = "imagem";
      mediaType = leitura.mediaType;
      descricao = "Imagem";
      break;
    case "texto":
      modo = "texto";
      descricao = leitura.descricao;
      texto = leitura.texto;
      break;
    default:
      modo = "sem_leitura";
      descricao = leitura.motivo;
  }
  const anexo: AnexoGuardado = {
    id: p.id ?? crypto.randomUUID(),
    conversaId: p.conversaId,
    nome,
    tamanho: p.bytes.length,
    // Tipo perigoso (HTML, SVG, script) é servido como binário genérico, nunca exibido.
    contentType: tipo.perigoso ? "application/octet-stream" : tipo.contentType,
    leitura: modo,
    descricao,
    ...(mediaType ? { mediaType } : {}),
    enviadoPor: p.quem.email,
    enviadoPorNome: p.quem.nome,
    enviadoEm: new Date().toISOString(),
    url: p.onde.url,
    blob: p.onde.blob,
    ...(texto !== undefined ? { texto } : {}),
  };
  if (!(await getConversasStore().criarAnexo(anexo, MAX_ANEXOS_POR_CONVERSA))) throw new ConversaCheia();
  return anexo;
}

/** Abre no navegador só PDF e foto confirmados pelo conteúdo; o resto baixa. */
export const abreNoNavegador = (a: Pick<AnexoGuardado, "leitura" | "contentType">) =>
  (a.leitura === "pdf" || a.leitura === "imagem") && a.contentType !== "application/octet-stream";

type ClienteDeArquivos = Pick<Anthropic, "files">;

/**
 * O id do arquivo na Files API, enviando o original se ainda não houver (ou se
 * o anterior venceu — quem chama limpa o id e chama de novo).
 */
export async function garantirNaApi(a: AnexoGuardado, cliente: ClienteDeArquivos): Promise<string> {
  if (a.fileId) return a.fileId;
  const bytes = await lerOriginal(a);
  const tipo = a.leitura === "pdf" ? "application/pdf" : (a.mediaType ?? a.contentType);
  const enviado = await cliente.files.upload({
    file: await toFile(bytes, a.nome, { type: tipo }),
    expires_in_seconds: ANEXO_VALIDADE_SEGUNDOS,
  });
  await getConversasStore().guardarFileId(a.id, enviado.id);
  a.fileId = enviado.id;
  return enviado.id;
}

/** Esquece as cópias da Files API desta conversa (uma delas venceu): o próximo pedido reenvia a partir do original. */
export async function esquecerCopiasNaApi(conversaId: string): Promise<void> {
  const store = getConversasStore();
  for (const a of await store.anexos(conversaId)) {
    if (a.fileId && !a.semOriginal) await store.guardarFileId(a.id, null);
  }
}

/** PNG, JPG ou GIF pelos primeiros bytes (o que o .docx aceita). */
export function formatoDaImagem(b: Uint8Array): "png" | "jpg" | "gif" | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return "gif";
  return null;
}
