import { z } from "zod";

/**
 * Os modelos e documentos internos da GTA (procuração, apresentações, modelos
 * de proposta…), para baixar em Documentos, separados por categoria.
 *
 * Como os manuais de Ajuda, os arquivos NÃO ficam no repositório (ele é
 * público): vão para o banco, atrás do login. Qualquer pessoa da equipe envia
 * e troca um documento e cria uma categoria nova ao enviar; só o administrador
 * exclui (decisão do dono, 15/12/2026).
 */

/** O que a lista mostra — sem o conteúdo do arquivo. */
export interface Documento {
  id: string;
  titulo: string;
  descricao: string;
  /** Texto livre; "" = sem categoria. Uma categoria existe enquanto algum documento a usa. */
  categoria: string;
  /** O nome com que o arquivo é baixado, com a extensão. */
  nomeArquivo: string;
  /** Tamanho do arquivo, em bytes. */
  tamanho: number;
  /** Quem enviou o arquivo atual (o envio original ou a última troca). */
  enviadoPor: string;
  enviadoPorNome: string;
  criadoEm: string;
  /** Quando o título, a descrição ou o arquivo mudou pela última vez. */
  atualizadoEm: string;
}

/**
 * 4 MB: a plataforma de hospedagem recusa pedidos acima de 4,5 MB, e a recusa
 * dela chega sem mensagem que a pessoa entenda. Recusar antes diz o motivo.
 */
export const TAMANHO_MAXIMO_DOCUMENTO = 4 * 1024 * 1024;

/** Título e categoria numa linha só: quebra de linha e caractere de controle viram espaço (o título entra nas instruções da assistente). */
const umaLinha = (s: string) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ");

export const dadosDoDocumentoSchema = z.object({
  titulo: z.string().transform(umaLinha).pipe(z.string().trim().min(1, "Informe o título").max(120)),
  descricao: z.string().trim().max(300).default(""),
  categoria: z.string().transform(umaLinha).pipe(z.string().trim().max(60, "A categoria passa de 60 caracteres.")).default(""),
});

/** Para comparar sem diferença de maiúscula nem de acento. */
export function semAcento(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
}

/** As categorias em uso, em ordem alfabética. */
export function categoriasDe(documentos: readonly Pick<Documento, "categoria">[]): string[] {
  return [...new Set(documentos.map((d) => d.categoria).filter(Boolean))].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

/**
 * A categoria como será gravada: se já existe uma igual (sem contar maiúscula
 * nem acento), usa a existente — "apresentacoes" entra em "Apresentações", e
 * não vira uma segunda categoria. Nova, ganha a inicial maiúscula.
 */
export function canonizarCategoria(digitada: string, existentes: readonly string[]): string {
  const limpa = digitada.replace(/\s+/g, " ").trim();
  if (!limpa) return "";
  const igual = existentes.find((c) => semAcento(c) === semAcento(limpa));
  return igual ?? limpa.charAt(0).toLocaleUpperCase("pt-BR") + limpa.slice(1);
}

/** A pesquisa da tela: pelo título ou pelo nome do arquivo, sem diferença de maiúscula nem de acento. */
export function filtrarDocumentos<T extends Pick<Documento, "titulo" | "nomeArquivo">>(documentos: readonly T[], termo: string): T[] {
  const t = semAcento(termo.trim());
  if (!t) return [...documentos];
  return documentos.filter((d) => semAcento(d.titulo).includes(t) || semAcento(d.nomeArquivo).includes(t));
}

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // "%PDF-"
const ZIP = [0x50, 0x4b, 0x03, 0x04]; // docx, xlsx, pptx, odt, ods
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // doc, xls, ppt
const PNG = [0x89, 0x50, 0x4e, 0x47];
const JPG = [0xff, 0xd8, 0xff];
const DWG = [0x41, 0x43, 0x31, 0x30]; // "AC10" (AC1015, AC1018…)
const RTF = [0x7b, 0x5c, 0x72, 0x74, 0x66]; // "{\rtf"

/**
 * Os tipos aceitos, pela extensão, com o começo que o arquivo precisa ter
 * (a extensão sozinha não prova nada). Sem HTML nem SVG: eles carregam script.
 */
const TIPOS: Record<string, { contentType: string; inicio?: number[] }> = {
  pdf: { contentType: "application/pdf", inicio: PDF },
  docx: { contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", inicio: ZIP },
  doc: { contentType: "application/msword", inicio: OLE },
  xlsx: { contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", inicio: ZIP },
  xls: { contentType: "application/vnd.ms-excel", inicio: OLE },
  pptx: { contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation", inicio: ZIP },
  ppt: { contentType: "application/vnd.ms-powerpoint", inicio: OLE },
  odt: { contentType: "application/vnd.oasis.opendocument.text", inicio: ZIP },
  ods: { contentType: "application/vnd.oasis.opendocument.spreadsheet", inicio: ZIP },
  rtf: { contentType: "application/rtf", inicio: RTF },
  txt: { contentType: "text/plain; charset=utf-8" },
  dwg: { contentType: "application/acad", inicio: DWG },
  dxf: { contentType: "application/dxf" },
  png: { contentType: "image/png", inicio: PNG },
  jpg: { contentType: "image/jpeg", inicio: JPG },
  jpeg: { contentType: "image/jpeg", inicio: JPG },
};

/** Para o `accept` do campo de arquivo e para a mensagem de recusa. */
export const EXTENSOES_ACEITAS = Object.keys(TIPOS).map((e) => `.${e}`);

/** "Word, Excel, PDF…" para a dica da tela. */
export const TIPOS_ACEITOS_LEGIVEL = "PDF, Word, Excel, PowerPoint, LibreOffice, RTF, TXT, DWG, DXF, PNG e JPG";

export function extensaoDe(nome: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(nome.trim());
  return m ? m[1].toLowerCase() : "";
}

/** O tipo do arquivo enviado, conferido pelo conteúdo; ou o motivo da recusa. */
export function conferirArquivo(nome: string, bytes: Uint8Array): { extensao: string; contentType: string } | { erro: string } {
  const extensao = extensaoDe(nome);
  const tipo = TIPOS[extensao];
  if (!tipo) return { erro: `Tipo de arquivo não aceito. Envie ${TIPOS_ACEITOS_LEGIVEL}.` };
  if (tipo.inicio && !tipo.inicio.every((b, i) => bytes[i] === b)) {
    return { erro: `O arquivo não é um .${extensao} válido. Confira se ele abre normalmente e envie de novo.` };
  }
  return { extensao, contentType: tipo.contentType };
}

/** O tipo de conteúdo para o download, pela extensão do nome guardado. */
export function contentTypeDe(nomeArquivo: string): string {
  return TIPOS[extensaoDe(nomeArquivo)]?.contentType ?? "application/octet-stream";
}

/**
 * O nome do arquivo baixado, a partir do nome enviado: sem caminho, sem os
 * caracteres que o Windows recusa, e com a extensão conferida.
 */
export function nomeDoArquivo(enviado: string, titulo: string, extensao: string): string {
  const semExtensao = (enviado.split(/[\\/]/).pop() ?? "").replace(/\.[a-z0-9]+$/i, "");
  const limpo = (semExtensao || titulo)
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 150);
  return `${limpo || "Documento"}.${extensao}`;
}
