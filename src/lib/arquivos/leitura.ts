import ExcelJS from "exceljs";
import JSZip from "jszip";
import { nomeLimpo } from "./nomes";

/**
 * Leitura dos arquivos anexados à conversa da Proposta com IA.
 *
 * A conversa aceita arquivo de qualquer tipo, e todo arquivo é guardado. A API
 * da Anthropic, porém, só lê PDF e texto como documento e JPG, PNG, GIF e WEBP
 * como imagem. Este módulo decide, no servidor e sem rede, o que fazer com cada
 * arquivo:
 * - PDF e imagem verdadeiros seguem como estão, e o modelo os lê direto;
 * - Word, Excel, PowerPoint, LibreOffice, RTF, HTML, ZIP e texto viram texto aqui;
 * - o resto fica guardado, sem leitura, com o motivo e o que a pessoa pode
 *   fazer para que seja lido.
 *
 * O tipo sai do conteúdo (os primeiros bytes) e não só do nome: a extensão
 * sozinha não prova nada, e um arquivo com nome de imagem pode ser uma página
 * com script.
 */

export type Leitura =
  | { tipo: "pdf" }
  | { tipo: "imagem"; mediaType: "image/jpeg" | "image/png" | "image/gif" | "image/webp" }
  | { tipo: "texto"; texto: string; cortado: boolean; descricao: string }
  | { tipo: "sem_leitura"; motivo: string };

export interface TipoDoArquivo {
  /** A extensão do nome, em minúsculas e sem o ponto ("" quando o nome não tem). */
  extensao: string;
  /** O Content-Type do download, conferido pelo conteúdo. */
  contentType: string;
  /** Pode ser exibido no navegador: só PDF, PNG, JPG, GIF e WEBP confirmados pelos bytes. */
  abreNoNavegador: boolean;
  /**
   * Página, imagem vetorial, script ou programa: o navegador executaria o que
   * vier dentro. Vai sempre como application/octet-stream, para baixar, e
   * nunca é exibido.
   */
  perigoso: boolean;
}

/** Teto padrão do texto entregue ao modelo, em caracteres. */
export const MAX_CARACTERES_LEITURA = 60_000;

/*
 * Limites contra arquivo compactado malicioso ("zip bomb"): poucos KB que se
 * descompactam em GB derrubariam o servidor. Valem para o .zip e também para
 * .docx, .xlsx, .pptx e LibreOffice, que são ZIP por dentro.
 */
const LIMITE_DESCOMPACTADO = 40 * 1024 * 1024;
const MAX_ENTRADAS_LISTADAS = 200;
const MAX_ENTRADAS_LIDAS = 30;

/** Teto das planilhas: além disso o texto não cabe no que o modelo lê. */
const MAX_LINHAS_POR_ABA = 2_000;
const MAX_COLUNAS = 50;

/*
 * Os limites do próprio Excel: um arquivo que passa deles não saiu de uma
 * planilha. O texto da célula é cortado ali; linha e coluna são recusadas.
 */
const MAX_LINHA_DO_EXCEL = 1_048_576;
const MAX_COLUNA_DO_EXCEL = 16_384;
const MAX_CARACTERES_DA_CELULA = 32_767;

/**
 * Teto do texto montado a partir de repetições: uma planilha guarda o texto uma
 * vez e o repete em quantas células quiser, e poucos KB virariam GB.
 */
const LIMITE_DE_TEXTO_MONTADO = 20_000_000;

/** Tabela dentro de tabela: cada nível monta de novo o texto dos de dentro. */
const MAX_TABELAS_ANINHADAS = 20;
/** Grupo dentro de grupo num RTF; um documento de verdade não chega a 100. */
const MAX_GRUPOS_RTF = 10_000;

/** Página de texto corrido, para estimar o número de páginas quando o arquivo não diz. */
const CARACTERES_POR_PAGINA = 3_000;

const MOTIVO = {
  corrompido: "Não foi possível abrir o arquivo; confira se ele abre normalmente.",
  vazio: "O arquivo está vazio.",
  grandeDemais:
    "O arquivo descompactado passa de 40 MB, e a leitura parou por segurança; envie só as partes que importam ou um PDF.",
  naoETexto: "O arquivo não contém texto legível; confira se ele abre normalmente.",
  semTexto: "O documento não tem texto para ler; se o conteúdo for imagem, envie em PDF.",
  planilhaVazia: "A planilha não tem dados para ler.",
  heic: "Foto em HEIC; envie em JPG ou PNG.",
  avif: "Imagem em AVIF; envie em JPG ou PNG.",
  outraImagem: "Imagem em formato que a leitura não abre; envie em JPG ou PNG.",
  svg: "Imagem vetorial (SVG); envie em PNG ou PDF.",
  rar7z: "Compactado em RAR/7z; envie em ZIP.",
  outroCompactado: "Compactado em formato que a leitura não abre; envie em ZIP.",
  zipComSenha: "Arquivo compactado com senha; envie sem a senha.",
  zipNoZip: "ZIP dentro de ZIP não é aberto; envie-o solto.",
  officeAntigo: "Formato antigo do Office; salve como .docx/.xlsx/.pptx ou PDF.",
  officeComSenha: "Arquivo do Office protegido por senha; salve sem a senha e envie de novo.",
  xlsb: "Planilha em formato binário (.xlsb); salve como .xlsx e envie de novo.",
  outlook: "Mensagem do Outlook (.msg); salve como PDF ou copie o texto na conversa.",
  cad: "Desenho do AutoCAD; envie a prancha em PDF.",
  mht: "Página salva em MHT; salve como PDF e envie de novo.",
  executavel: "Programa executável; não é lido.",
  video: "Vídeo não é lido; descreva na conversa o que importa nele.",
  audio: "Áudio não é lido; descreva na conversa o que importa nele.",
} as const;

function motivoGenerico(extensao: string): string {
  return extensao
    ? `A leitura não abre arquivos .${extensao}; se o conteúdo importar, envie em PDF.`
    : "A leitura não reconheceu o tipo do arquivo; se o conteúdo importar, envie em PDF.";
}

/* ------------------------------------------------------------------------ */
/* Tipo do arquivo: assinatura (primeiros bytes) e extensão                  */
/* ------------------------------------------------------------------------ */

type Assinatura =
  | "pdf"
  | "png"
  | "jpg"
  | "gif"
  | "webp"
  | "heic"
  | "avif"
  | "tiff"
  | "zip"
  | "rar"
  | "7z"
  | "compactado"
  | "ole"
  | "dwg"
  | "rtf"
  | "executavel"
  | "video"
  | "audio"
  | "html"
  | "svg"
  | "mht";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPG = [0xff, 0xd8, 0xff];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]; // doc, xls, ppt, msg
const SETE_Z = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c];
const XZ = [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00];
const ELF = [0x7f, 0x45, 0x4c, 0x46];
const MACH_O = [
  [0xfe, 0xed, 0xfa, 0xce],
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe],
];
const MATROSKA = [0x1a, 0x45, 0xdf, 0xa3]; // mkv, webm
const ASF = [0x30, 0x26, 0xb2, 0x75]; // wmv, wma

/** Marcas da caixa "ftyp" (formatos ISO): a mesma caixa serve a foto HEIC, AVIF, vídeo MP4 e áudio M4A. */
const MARCAS_AVIF = new Set(["avif", "avis"]);
const MARCAS_HEIF = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "heif"]);
const MARCAS_AUDIO = new Set(["M4A ", "M4B ", "M4P "]);
const MARCA_VIDEO = /^(?:iso\d|mp4\d|mp71|avc1|M4V|qt {2}|3g|dash|mmp4|MSNV|f4v|XAVC)/;

function bytesIguais(b: Uint8Array, assinatura: readonly number[], desde = 0): boolean {
  if (b.length < desde + assinatura.length) return false;
  for (let i = 0; i < assinatura.length; i++) if (b[desde + i] !== assinatura[i]) return false;
  return true;
}

/** Os bytes como texto de 1 byte por caractere, para comparar com assinaturas em ASCII. */
function ascii(b: Uint8Array, desde: number, n: number): string {
  let s = "";
  const fim = Math.min(b.length, desde + n);
  for (let i = desde; i < fim; i++) s += String.fromCharCode(b[i]);
  return s;
}

function marcaFtyp(b: Uint8Array): Assinatura | null {
  const tamanhoDaCaixa = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const fim = Math.min(b.length, tamanhoDaCaixa, 256);
  const marcas = [ascii(b, 8, 4)];
  for (let i = 16; i + 4 <= fim; i += 4) marcas.push(ascii(b, i, 4));
  // AVIF antes de HEIF: o AVIF também declara "mif1", que é marca do HEIF.
  if (marcas.some((m) => MARCAS_AVIF.has(m))) return "avif";
  if (marcas.some((m) => MARCAS_HEIF.has(m))) return "heic";
  if (MARCAS_AUDIO.has(marcas[0])) return "audio";
  return MARCA_VIDEO.test(marcas[0]) ? "video" : null;
}

function ehExecutavel(b: Uint8Array, inicio: string): boolean {
  // "MZ" sozinho aparece em texto comum; o cabeçalho do DOS/Windows tem bytes nulos logo depois.
  if (inicio.startsWith("MZ") && b.subarray(2, 64).includes(0)) return true;
  return bytesIguais(b, ELF) || MACH_O.some((s) => bytesIguais(b, s));
}

/** O começo do arquivo como texto, para reconhecer marcação (HTML, SVG, MHT). */
function inicioComoTexto(b: Uint8Array, n: number): string {
  const parte = b.subarray(0, n);
  if (parte[0] === 0xff && parte[1] === 0xfe) return decodificar("utf-16le", parte);
  if (parte[0] === 0xfe && parte[1] === 0xff) return decodificar("utf-16be", parte);
  return ascii(parte, 0, parte.length).replace(/^ï»¿/, "");
}

/**
 * Marcação que o navegador executaria. Segue, de forma resumida, o que os
 * navegadores olham no começo do arquivo para tratá-lo como página.
 */
function marcacaoNoInicio(b: Uint8Array): "html" | "svg" | "mht" | null {
  const inicio = inicioComoTexto(b, 1024).replace(/^﻿/, "").trimStart().toLowerCase();
  if (/^[\w-]+:/.test(inicio) && /(^|\n)mime-version:/.test(inicio) && inicio.includes("multipart/related")) return "mht";
  if (!inicio.startsWith("<")) return null;
  if (/^<!doctype\s+svg|^<svg[\s>]/.test(inicio) || (inicio.startsWith("<?xml") && /<svg[\s>]/.test(inicio))) return "svg";
  if (inicio.startsWith("<?xml") && (/<html[\s>]/.test(inicio) || inicio.includes("http://www.w3.org/1999/xhtml"))) return "html";
  if (/^<(?:!doctype\s+html|html|head|body|script|iframe|h1|div|font|table|a|style|title|b|br|p|!--)[\s>/]/.test(inicio)) return "html";
  return null;
}

function assinaturaDe(b: Uint8Array): Assinatura | null {
  const ini = ascii(b, 0, 16);
  if (ini.startsWith("%PDF-")) return "pdf";
  if (bytesIguais(b, PNG)) return "png";
  if (bytesIguais(b, JPG)) return "jpg";
  if (ini.startsWith("GIF87a") || ini.startsWith("GIF89a")) return "gif";
  if (ini.startsWith("RIFF")) {
    const forma = ini.slice(8, 12);
    if (forma === "WEBP") return "webp";
    if (forma === "WAVE") return "audio";
    if (forma === "AVI ") return "video";
  }
  if (ini.slice(4, 8) === "ftyp") {
    const marca = marcaFtyp(b);
    if (marca) return marca;
  }
  if (ini.startsWith("II*\u0000") || ini.startsWith("MM\u0000*")) return "tiff";
  if (ini.startsWith("PK\u0003\u0004") || ini.startsWith("PK\u0005\u0006") || ini.startsWith("PK\u0007\u0008")) return "zip";
  if (ini.startsWith("Rar!\u001a\u0007")) return "rar";
  if (bytesIguais(b, SETE_Z)) return "7z";
  if (bytesIguais(b, [0x1f, 0x8b]) || /^BZh[1-9]/.test(ini) || bytesIguais(b, XZ) || ascii(b, 257, 5) === "ustar") return "compactado";
  if (bytesIguais(b, OLE)) return "ole";
  if (/^AC(?:10\d\d|1\.\d|2\.\d)/.test(ini)) return "dwg";
  if (ini.startsWith("{\\rtf")) return "rtf";
  if (ehExecutavel(b, ini)) return "executavel";
  if (ini.startsWith("ID3") || ini.startsWith("OggS") || ini.startsWith("fLaC")) return "audio";
  if (bytesIguais(b, MATROSKA) || bytesIguais(b, ASF) || ini.startsWith("FLV\u0001")) return "video";
  return marcacaoNoInicio(b);
}

function extensaoDe(nome: string): string {
  const m = /\.([a-z0-9]+)$/i.exec(nome.trim());
  return m ? m[1].toLowerCase() : "";
}

/** Os formatos que o navegador exibe sem risco, quando confirmados pelos bytes. */
const ABREM_NO_NAVEGADOR = new Set<Assinatura>(["pdf", "png", "jpg", "gif", "webp"]);

const EXTENSOES_PERIGOSAS = new Set([
  // Páginas e imagens vetoriais: o navegador executa o script que vier dentro.
  "html", "htm", "xhtml", "xht", "shtml", "mht", "mhtml", "svg", "svgz", "xsl", "xslt", "hta",
  // Scripts, programas e instaladores: um duplo clique no arquivo baixado os executa.
  "js", "mjs", "cjs", "jse", "vbs", "vbe", "wsf", "wsh", "ps1", "psm1", "bat", "cmd", "com", "exe", "msi", "msp",
  "scr", "pif", "cpl", "dll", "jar", "sh", "lnk", "reg", "chm", "swf", "application", "appx", "msix", "apk",
  "dmg", "pkg", "iso", "img", "vhd", "vhdx", "url", "scf", "inf",
]);

/** XML que vale conferir por script embutido (XSLT, XHTML ou SVG dentro). */
const EXTENSOES_XML = new Set(["xml", "rss", "atom", "kml", "gpx", "xsd", "plist"]);

const MIME_POR_EXTENSAO: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  tif: "image/tiff",
  tiff: "image/tiff",
  bmp: "image/bmp",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  xltx: "application/vnd.openxmlformats-officedocument.spreadsheetml.template",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pptm: "application/vnd.ms-powerpoint.presentation.macroEnabled.12",
  ppsx: "application/vnd.openxmlformats-officedocument.presentationml.slideshow",
  potx: "application/vnd.openxmlformats-officedocument.presentationml.template",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  msg: "application/vnd.ms-outlook",
  rtf: "application/rtf",
  txt: "text/plain; charset=utf-8",
  text: "text/plain; charset=utf-8",
  log: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  markdown: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  tsv: "text/tab-separated-values; charset=utf-8",
  json: "application/json",
  xml: "application/xml",
  yml: "text/plain; charset=utf-8",
  yaml: "text/plain; charset=utf-8",
  dwg: "application/acad",
  dxf: "application/dxf",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
  gz: "application/gzip",
  mp4: "video/mp4",
  mov: "video/quicktime",
  avi: "video/x-msvideo",
  mkv: "video/x-matroska",
  webm: "video/webm",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
};

/** O tipo que o conteúdo prova, quando a extensão não é a dele. */
const MIME_POR_ASSINATURA: Partial<Record<Assinatura, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  avif: "image/avif",
  tiff: "image/tiff",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
  dwg: "application/acad",
  rtf: "application/rtf",
};

/** A assinatura que o formato de cada extensão exige: sem ela, a extensão não prova nada. */
const ASSINATURA_DA_EXTENSAO: Record<string, Assinatura> = {
  pdf: "pdf",
  png: "png",
  jpg: "jpg",
  jpeg: "jpg",
  gif: "gif",
  webp: "webp",
  heic: "heic",
  heif: "heic",
  avif: "avif",
  tif: "tiff",
  tiff: "tiff",
  docx: "zip",
  docm: "zip",
  dotx: "zip",
  xlsx: "zip",
  xlsm: "zip",
  xltx: "zip",
  xlsb: "zip",
  pptx: "zip",
  pptm: "zip",
  ppsx: "zip",
  potx: "zip",
  odt: "zip",
  ods: "zip",
  odp: "zip",
  zip: "zip",
  doc: "ole",
  xls: "ole",
  ppt: "ole",
  msg: "ole",
  rar: "rar",
  "7z": "7z",
  dwg: "dwg",
  rtf: "rtf",
};

const OCTET_STREAM = "application/octet-stream";

function contentTypePara(extensao: string, assinatura: Assinatura | null): string {
  const exigida = ASSINATURA_DA_EXTENSAO[extensao];
  if (exigida) {
    if (assinatura === exigida) return MIME_POR_EXTENSAO[extensao] ?? OCTET_STREAM;
    return (assinatura && MIME_POR_ASSINATURA[assinatura]) || OCTET_STREAM;
  }
  // Conteúdo de formato conhecido com uma extensão que não é a dele (PNG chamado de .txt): vale o conteúdo.
  if (assinatura && MIME_POR_ASSINATURA[assinatura]) return MIME_POR_ASSINATURA[assinatura];
  return MIME_POR_EXTENSAO[extensao] ?? OCTET_STREAM;
}

/**
 * XML só executa script quando traz XHTML, SVG ou uma folha XSLT; XML de
 * dados comum é exibido como árvore. Olha o arquivo inteiro, porque o script
 * pode estar no fim.
 */
function xmlComScript(b: Uint8Array): boolean {
  const texto = decodificarTexto(b).toLowerCase();
  return (
    /<(?:[\w.-]+:)?script[\s>/]/.test(texto) ||
    texto.includes("<?xml-stylesheet") ||
    texto.includes("http://www.w3.org/1999/xhtml") ||
    texto.includes("http://www.w3.org/2000/svg") ||
    texto.includes("javascript:")
  );
}

/**
 * O tipo do arquivo para guardar e baixar: decide pelo conteúdo (os primeiros
 * bytes) e pela extensão. O que é perigoso nunca é exibido no navegador.
 */
export function tipoDoArquivo(nome: string, bytes: Uint8Array): TipoDoArquivo {
  const extensao = extensaoDe(nome);
  const assinatura = assinaturaDe(bytes);
  const perigoso =
    EXTENSOES_PERIGOSAS.has(extensao) ||
    assinatura === "executavel" ||
    assinatura === "html" ||
    assinatura === "svg" ||
    assinatura === "mht" ||
    ((EXTENSOES_XML.has(extensao) || inicioComoTexto(bytes, 64).replace(/^﻿/, "").trimStart().startsWith("<?xml")) &&
      xmlComScript(bytes));
  if (perigoso) return { extensao, contentType: OCTET_STREAM, abreNoNavegador: false, perigoso: true };
  return {
    extensao,
    contentType: contentTypePara(extensao, assinatura),
    abreNoNavegador: assinatura !== null && ABREM_NO_NAVEGADOR.has(assinatura),
    perigoso: false,
  };
}

/* ------------------------------------------------------------------------ */
/* Leitura                                                                    */
/* ------------------------------------------------------------------------ */

const EXTENSOES_TEXTO = new Set(["txt", "text", "md", "markdown", "csv", "tsv", "json", "xml", "log", "yml", "yaml"]);
const EXTENSOES_HTML = new Set(["html", "htm", "xhtml", "xht"]);
const EXTENSOES_IMAGEM = new Set(["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif", "bmp", "tif", "tiff"]);
const EXTENSOES_COMPACTADAS = new Set(["zip", "rar", "7z", "gz", "tgz", "tar", "bz2", "xz"]);
const EXTENSOES_OFFICE_ANTIGO = new Set(["doc", "xls", "ppt", "dot", "xlt", "pot", "pps"]);
const EXTENSOES_OFFICE_NOVO = new Set(["docx", "docm", "dotx", "xlsx", "xlsm", "xltx", "pptx", "pptm", "ppsx", "potx"]);
const EXTENSOES_ODF = new Set(["odt", "ott", "ods", "ots", "odp", "otp"]);
const EXTENSOES_VIDEO = new Set(["mp4", "mov", "avi", "mkv", "webm", "wmv", "m4v", "3gp", "flv", "mpg", "mpeg"]);
const EXTENSOES_AUDIO = new Set(["mp3", "wav", "m4a", "ogg", "opus", "flac", "aac", "wma", "amr"]);

/** O que dentro de um ZIP vale descompactar para ler. */
const LEGIVEIS_NO_ZIP = new Set([...EXTENSOES_TEXTO, ...EXTENSOES_HTML, ...EXTENSOES_OFFICE_NOVO, ...EXTENSOES_ODF, "rtf"]);

type LeituraInterna = Exclude<Leitura, { tipo: "texto" }> | { tipo: "texto"; texto: string; descricao: string };

interface Orcamento {
  /** Bytes descompactados que ainda podem sair, somando todas as partes lidas. */
  restante: number;
  /** Caracteres que ainda podem sair das linhas de planilha, contando cada repetição. */
  texto: number;
}

/** Reserva o texto de uma linha de planilha; `false` quando ela não cabe mais. */
function cabeNoTexto(orcamento: Orcamento, celulas: readonly string[]): boolean {
  const n = celulas.reduce((soma, c) => soma + c.length + 3, 0);
  if (n > orcamento.texto) return false;
  orcamento.texto -= n;
  return true;
}

interface Contexto {
  /** 0 = o arquivo enviado; 1 = um arquivo dentro de um ZIP (ZIP dentro dele não é aberto). */
  nivel: 0 | 1;
  orcamento: Orcamento;
}

/** Falha com um motivo para a pessoa; a leitura vira "sem leitura" com ele. */
class ErroDeLeitura extends Error {
  constructor(readonly motivo: string) {
    super(motivo);
    this.name = "ErroDeLeitura";
  }
}

/** O total descompactado passou do limite. */
class LimiteExcedido extends ErroDeLeitura {
  constructor() {
    super(MOTIVO.grandeDemais);
    this.name = "LimiteExcedido";
  }
}

function semLeitura(motivo: string): Extract<Leitura, { tipo: "sem_leitura" }> {
  return { tipo: "sem_leitura", motivo };
}

/**
 * Lê o arquivo para o modelo: PDF e imagem seguem como estão, os formatos
 * conhecidos viram texto e o resto fica sem leitura, com o motivo. Nunca
 * lança: arquivo corrompido vira "sem leitura".
 */
export async function lerConteudo(nome: string, bytes: Uint8Array, opcoes?: { maxCaracteres?: number }): Promise<Leitura> {
  const pedido = opcoes?.maxCaracteres;
  const max = pedido !== undefined && Number.isFinite(pedido) && pedido > 0 ? Math.floor(pedido) : MAX_CARACTERES_LEITURA;
  let leitura: LeituraInterna;
  try {
    leitura = await lerInterno(nome, bytes, { nivel: 0, orcamento: { restante: LIMITE_DESCOMPACTADO, texto: LIMITE_DE_TEXTO_MONTADO } });
  } catch (erro) {
    return semLeitura(erro instanceof ErroDeLeitura ? erro.motivo : MOTIVO.corrompido);
  }
  if (leitura.tipo !== "texto") return leitura;
  const total = leitura.texto.length;
  if (total <= max) return { tipo: "texto", texto: leitura.texto, cortado: false, descricao: leitura.descricao };
  let fim = max;
  // Não parte um caractere que ocupa dois códigos (emoji, alguns símbolos).
  const ultimo = leitura.texto.charCodeAt(fim - 1);
  if (ultimo >= 0xd800 && ultimo <= 0xdbff) fim--;
  const lido = `lidos os primeiros ${milhar(fim)} de ${milhar(total)} caracteres`;
  const descricao = leitura.descricao.endsWith(".")
    ? `${leitura.descricao} ${lido.charAt(0).toUpperCase()}${lido.slice(1)}.`
    : `${leitura.descricao}; ${lido}`;
  return { tipo: "texto", texto: leitura.texto.slice(0, fim), cortado: true, descricao };
}

async function lerInterno(nome: string, bytes: Uint8Array, ctx: Contexto): Promise<LeituraInterna> {
  if (bytes.length === 0) return semLeitura(MOTIVO.vazio);
  const extensao = extensaoDe(nome);
  const assinatura = assinaturaDe(bytes);
  switch (assinatura) {
    case "pdf":
      return { tipo: "pdf" };
    case "png":
      return { tipo: "imagem", mediaType: "image/png" };
    case "jpg":
      return { tipo: "imagem", mediaType: "image/jpeg" };
    case "gif":
      return { tipo: "imagem", mediaType: "image/gif" };
    case "webp":
      return { tipo: "imagem", mediaType: "image/webp" };
    case "heic":
      return semLeitura(MOTIVO.heic);
    case "avif":
      return semLeitura(MOTIVO.avif);
    case "tiff":
      return semLeitura(MOTIVO.outraImagem);
    case "rar":
    case "7z":
      return semLeitura(MOTIVO.rar7z);
    case "compactado":
      return semLeitura(MOTIVO.outroCompactado);
    case "ole":
      return semLeitura(motivoDoOle(extensao));
    case "dwg":
      return semLeitura(MOTIVO.cad);
    case "rtf":
      return lerRtf(bytes);
    case "executavel":
      return semLeitura(MOTIVO.executavel);
    case "video":
      return semLeitura(MOTIVO.video);
    case "audio":
      return semLeitura(MOTIVO.audio);
    case "svg":
      return semLeitura(MOTIVO.svg);
    case "mht":
      return semLeitura(MOTIVO.mht);
    case "zip":
      return lerZip(extensao, bytes, ctx);
    case "html":
    case null:
      break;
  }

  // Sem assinatura binária: decide pela extensão.
  if (EXTENSOES_TEXTO.has(extensao)) return lerTexto(extensao, bytes);
  if (EXTENSOES_HTML.has(extensao) || assinatura === "html") return lerHtml(bytes);
  if (extensao === "dwg" || extensao === "dxf") return semLeitura(MOTIVO.cad);
  if (EXTENSOES_OFFICE_ANTIGO.has(extensao)) return semLeitura(MOTIVO.officeAntigo);
  if (extensao === "svg" || extensao === "svgz") return semLeitura(MOTIVO.svg);
  if (extensao === "mht" || extensao === "mhtml") return semLeitura(MOTIVO.mht);
  // A extensão promete um formato com assinatura, e os bytes não a têm.
  if (ASSINATURA_DA_EXTENSAO[extensao]) return semLeitura(MOTIVO.corrompido);
  if (EXTENSOES_IMAGEM.has(extensao)) return semLeitura(MOTIVO.outraImagem);
  if (EXTENSOES_VIDEO.has(extensao)) return semLeitura(MOTIVO.video);
  if (EXTENSOES_AUDIO.has(extensao)) return semLeitura(MOTIVO.audio);
  if (EXTENSOES_COMPACTADAS.has(extensao)) return semLeitura(MOTIVO.outroCompactado);
  // Sem extensão ("LEIAME"): lê se for claramente texto.
  if (!extensao && pareceTexto(bytes)) return lerTexto("txt", bytes);
  return semLeitura(motivoGenerico(extensao));
}

function motivoDoOle(extensao: string): string {
  // O Office guarda o .docx/.xlsx/.pptx com senha dentro de um contêiner OLE, como os formatos antigos.
  if (EXTENSOES_OFFICE_NOVO.has(extensao)) return MOTIVO.officeComSenha;
  if (extensao === "msg") return MOTIVO.outlook;
  return MOTIVO.officeAntigo;
}

/* ------------------------------------------------------------------------ */
/* Texto puro e HTML                                                          */
/* ------------------------------------------------------------------------ */

function decodificar(codificacao: string, b: Uint8Array): string {
  try {
    return new TextDecoder(codificacao).decode(b);
  } catch {
    return Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("latin1");
  }
}

/**
 * Texto em UTF-8 (com ou sem BOM), UTF-16 com BOM ou, se o UTF-8 não fechar,
 * Windows-1252 (o "ANSI" do Windows em português, que é o latin1 com aspas e
 * travessões). Num arquivo latin1, quase todo caractere acentuado é uma
 * sequência inválida em UTF-8; num UTF-8 com um byte estragado, as sequências
 * válidas são maioria. Por isso a comparação.
 */
function decodificarTexto(b: Uint8Array): string {
  if (b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return decodificar("utf-8", b);
  if (b[0] === 0xff && b[1] === 0xfe) return decodificar("utf-16le", b);
  if (b[0] === 0xfe && b[1] === 0xff) return decodificar("utf-16be", b);
  const utf8 = decodificar("utf-8", b);
  let invalidos = 0;
  let validos = 0;
  for (let i = 0; i < utf8.length; i++) {
    const c = utf8.charCodeAt(i);
    if (c === 0xfffd) invalidos++;
    else if (c > 0x7f) validos++;
  }
  return invalidos > validos ? decodificar("windows-1252", b) : utf8;
}

/** Sem byte nulo e quase sem caractere de controle: texto, e não binário. */
function pareceTexto(b: Uint8Array): boolean {
  if ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff)) return true;
  const amostra = b.subarray(0, 8192);
  let controles = 0;
  for (const c of amostra) {
    if (c === 0) return false;
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x0c && c !== 0x1b) || c === 0x7f) controles++;
  }
  return controles <= amostra.length * 0.02;
}

function contarLinhas(texto: string): number {
  let n = 1;
  for (let i = 0; i < texto.length; i++) if (texto.charCodeAt(i) === 10) n++;
  return n;
}

function lerTexto(extensao: string, bytes: Uint8Array): LeituraInterna {
  if (!pareceTexto(bytes)) return semLeitura(MOTIVO.naoETexto);
  const texto = decodificarTexto(bytes).replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  if (!texto.trim()) return semLeitura(MOTIVO.vazio);
  const linhas = plural(contarLinhas(texto.trimEnd()), "linha", "linhas");
  const descricao: Record<string, string> = {
    csv: `Tabela em CSV com ${linhas}`,
    tsv: `Tabela em TSV com ${linhas}`,
    json: `Dados em JSON com ${linhas}`,
    xml: `Arquivo XML com ${linhas}`,
    md: `Texto em Markdown com ${linhas}`,
    markdown: `Texto em Markdown com ${linhas}`,
    log: `Registro (log) com ${linhas}`,
  };
  return { tipo: "texto", texto, descricao: descricao[extensao] ?? `Texto com ${linhas}` };
}

const ENTIDADES_XML: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** As entidades nomeadas que aparecem em página em português; as numéricas são todas tratadas. */
const ENTIDADES_HTML: Record<string, string> = (() => {
  const mapa: Record<string, string> = {
    ...ENTIDADES_XML,
    nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", shy: "", zwnj: "", zwj: "", lrm: "", rlm: "",
    ordm: "º", ordf: "ª", deg: "°", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»",
    ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", sbquo: "‚", bdquo: "„", bull: "•", middot: "·",
    copy: "©", reg: "®", trade: "™", euro: "€", cent: "¢", pound: "£", yen: "¥", sect: "§", para: "¶",
    sup1: "¹", sup2: "²", sup3: "³", frac12: "½", frac14: "¼", frac34: "¾", times: "×", divide: "÷",
    plusmn: "±", micro: "µ", szlig: "ß", oslash: "ø", Oslash: "Ø", aelig: "æ", AElig: "Æ",
    larr: "←", rarr: "→", uarr: "↑", darr: "↓", le: "≤", ge: "≥", ne: "≠", asymp: "≈", infin: "∞",
    Omega: "Ω", Delta: "Δ", alpha: "α", beta: "β", pi: "π", phi: "φ", Phi: "Φ", radic: "√", sum: "∑",
  };
  // Letras acentuadas: "aacute" = "a" + acento agudo, e assim por diante.
  const acentos: Record<string, string> = { acute: "́", grave: "̀", circ: "̂", tilde: "̃", uml: "̈", cedil: "̧", ring: "̊" };
  for (const [nome, marca] of Object.entries(acentos)) {
    for (const letra of "aeiouycnAEIOUYCN") {
      const composta = (letra + marca).normalize("NFC");
      if (composta.length === 1) mapa[letra + nome] = composta;
    }
  }
  return mapa;
})();

function decodificarEntidades(s: string, nomeadas: Record<string, string> = ENTIDADES_XML): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,31});/g, (inteira, corpo: string) => {
    if (corpo[0] === "#") {
      const cp = corpo[1] === "x" || corpo[1] === "X" ? parseInt(corpo.slice(2), 16) : parseInt(corpo.slice(1), 10);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : "";
    }
    return nomeadas[corpo] ?? nomeadas[corpo.toLowerCase()] ?? inteira;
  });
}

/** Linhas sem espaço sobrando e no máximo uma linha em branco seguida. */
function arrumarLinhas(texto: string): string {
  return texto
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Sem a barra que sobra no fim da linha de uma tabela ("célula | célula |"). */
function semBarraNoFim(linha: string): string {
  const l = linha.trimEnd();
  return l.endsWith("|") ? l.slice(0, -1).trimEnd() : linha;
}

/**
 * Troca as tags. Depois do último ">" nenhuma fecha, e a busca para ali: sem
 * isso, cada "<a" sem fim faria a expressão ir até o fim da página de novo.
 */
function trocarTags(html: string, tag: RegExp, por: string): string {
  const fim = html.lastIndexOf(">") + 1;
  return html.slice(0, fim).replace(tag, por) + html.slice(fim);
}

/** O conteúdo do primeiro <title>. */
function tituloDoHtml(html: string): string {
  const abertura = /<title\b[^>]*>/i.exec(html.slice(0, html.lastIndexOf(">") + 1));
  if (!abertura) return "";
  const resto = html.slice(abertura.index + abertura[0].length);
  const fim = resto.search(/<\/title\s*>/i);
  return fim < 0 ? "" : resto.slice(0, fim);
}

/**
 * Tira os elementos cujo conteúdo não é texto da página, da abertura ao
 * primeiro fechamento. Um elemento sem fechamento é lembrado, para a busca do
 * fim não se repetir a cada abertura.
 */
function semElementosIgnorados(html: string): string {
  const abertura = /<(script|style|noscript|template|svg|math|head|object|iframe|textarea|select)\b/gi;
  const semFechamento = new Set<string>();
  const partes: string[] = [];
  let desde = 0;
  let m: RegExpExecArray | null;
  while ((m = abertura.exec(html))) {
    const nome = m[1].toLowerCase();
    if (semFechamento.has(nome)) continue;
    const fechamento = new RegExp(`</${nome}\\s*>`, "gi");
    fechamento.lastIndex = abertura.lastIndex;
    if (!fechamento.test(html)) {
      semFechamento.add(nome);
      continue;
    }
    partes.push(html.slice(desde, m.index), " ");
    desde = abertura.lastIndex = fechamento.lastIndex;
  }
  return partes.join("") + html.slice(desde);
}

const TAG_DE_BLOCO =
  /<\/?(?:p|div|tr|h[1-6]|ul|ol|li|table|thead|tbody|tfoot|caption|section|article|header|footer|nav|aside|main|blockquote|pre|hr|dl|dt|dd|figure|figcaption|form|fieldset|address)\b[^>]*>/gi;

/**
 * O texto de uma página, sem as marcações. Nada é executado: script, estilo e
 * comentários saem inteiros, com o conteúdo, antes de tirar as demais tags.
 * Cada passo percorre a página uma vez só, mesmo malformada.
 */
function textoDoHtml(html: string): string {
  const titulo = tituloDoHtml(html);
  let corpo = semElementosIgnorados(html.replace(/<!--[\s\S]*?(?:-->|$)/g, " ")).replace(/<(?:script|style)\b[\s\S]*$/i, " ");
  corpo = trocarTags(corpo, /<br\b[^>]*>/gi, "\n").replace(/<\/(?:td|th)\s*>/gi, " | ");
  corpo = trocarTags(corpo, /<li\b[^>]*>/gi, "\n- ");
  corpo = trocarTags(corpo, TAG_DE_BLOCO, "\n");
  corpo = trocarTags(corpo, /<\/?[a-zA-Z!?][^>]*>/g, "");
  // Cada bloco numa linha, sem linha em branco: o fim de um bloco e o começo do
  // seguinte (</tr><tr>) dariam duas quebras e separariam as linhas da tabela.
  const texto = arrumarLinhas(decodificarEntidades(corpo, ENTIDADES_HTML))
    .split("\n")
    .map((l) => semBarraNoFim(l).replace(/^\|\s*/, ""))
    .filter(Boolean)
    .join("\n");
  const tituloLimpo = arrumarLinhas(decodificarEntidades(trocarTags(titulo, /<[^>]*>/g, ""), ENTIDADES_HTML));
  return [tituloLimpo && !texto.startsWith(tituloLimpo) ? `Título: ${tituloLimpo}` : "", texto].filter(Boolean).join("\n\n");
}

function lerHtml(bytes: Uint8Array): LeituraInterna {
  const texto = textoDoHtml(decodificarTexto(bytes));
  if (!texto) return semLeitura(MOTIVO.semTexto);
  return { tipo: "texto", texto, descricao: `Página HTML, só o texto, com ${plural(contarLinhas(texto), "linha", "linhas")}` };
}

/* ------------------------------------------------------------------------ */
/* RTF                                                                        */
/* ------------------------------------------------------------------------ */

/** Grupos do RTF que não são texto do documento (tabelas de fonte, imagens, metadados, códigos de campo). */
const DESTINOS_RTF_IGNORADOS = new Set([
  "fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "objdata", "header", "headerl", "headerr", "headerf",
  "footer", "footerl", "footerr", "footerf", "listtable", "listoverridetable", "rsidtbl", "generator", "themedata",
  "colorschememapping", "datastore", "latentstyles", "xmlnstbl", "filetbl", "revtbl", "pgdsctbl", "mmathPr", "fldinst",
  "bkmkstart", "bkmkend", "nonshppict", "shppict", "shpinst", "sp", "sn", "sv", "template", "docvar", "wgrffmtfilter",
  "pnseclvl", "listpicture", "fchars", "lchars", "xe", "tc", "private", "atnid", "atnauthor", "annotation", "ftnsep",
  "ftnsepc", "ftncn", "aftnsep", "aftnsepc", "aftncn", "userprops", "operator", "author", "title", "subject",
]);

const SIMBOLOS_RTF: Record<string, string> = {
  emdash: "—", endash: "–", bullet: "•", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”",
  emspace: " ", enspace: " ", qmspace: " ",
};

let tabelaCp1252: string[] | null = null;
function caractereCp1252(byte: number): string {
  if (!tabelaCp1252) {
    const decodificador = (() => {
      try {
        return new TextDecoder("windows-1252");
      } catch {
        return null;
      }
    })();
    tabelaCp1252 = Array.from({ length: 256 }, (_, b) => (decodificador ? decodificador.decode(Uint8Array.of(b)) : String.fromCharCode(b)));
  }
  return tabelaCp1252[byte] ?? "";
}

/**
 * Texto aproximado de um RTF: percorre grupos e palavras de controle, descarta
 * os grupos que não são texto e converte os escapes (\'e7, \u231?) em
 * caracteres. Tabelas saem como "célula | célula".
 */
function textoDoRtf(bytes: Uint8Array): string {
  const s = decodificar("windows-1252", bytes);
  const pronto: string[] = [];
  let saida: string[] = [];
  const pilha: { pular: boolean; uc: number }[] = [];
  let estado = { pular: false, uc: 1 };
  // Depois de \uN, o RTF traz N caracteres de reserva para leitores antigos; são pulados.
  let reservaAPular = 0;
  let inicioDeGrupo = false;
  const palavra = /\\([a-zA-Z]{1,32})(-?\d{1,10})? ?/y;
  const escrever = (t: string) => {
    if (estado.pular) return;
    if (reservaAPular > 0) {
      reservaAPular--;
      return;
    }
    saida.push(t);
  };
  let i = 0;
  while (i < s.length) {
    if (saida.length >= 8192) {
      // Um item por caractere ocupa oito vezes o texto: junta de tempos em tempos.
      pronto.push(saida.join(""));
      saida = [];
    }
    const c = s[i];
    if (c === "{") {
      if (pilha.length >= MAX_GRUPOS_RTF) throw new ErroDeLeitura(MOTIVO.corrompido);
      pilha.push(estado);
      estado = { ...estado };
      inicioDeGrupo = true;
      i++;
      continue;
    }
    if (c === "}") {
      estado = pilha.pop() ?? { pular: false, uc: 1 };
      inicioDeGrupo = false;
      reservaAPular = 0;
      i++;
      continue;
    }
    if (c === "\\") {
      palavra.lastIndex = i;
      const m = palavra.exec(s);
      if (m) {
        i = palavra.lastIndex;
        const primeiroDoGrupo = inicioDeGrupo;
        inicioDeGrupo = false;
        const nome = m[1];
        const parametro = m[2] === undefined ? null : Number(m[2]);
        if (nome === "bin") {
          i += Math.max(0, parametro ?? 0);
          continue;
        }
        if (primeiroDoGrupo && DESTINOS_RTF_IGNORADOS.has(nome)) {
          estado.pular = true;
          continue;
        }
        if (estado.pular) continue;
        switch (nome) {
          case "par":
          case "line":
          case "sect":
          case "page":
          case "row":
          case "nestrow":
            reservaAPular = 0;
            saida.push("\n");
            break;
          case "cell":
          case "nestcell":
            reservaAPular = 0;
            saida.push(" | ");
            break;
          case "tab":
            escrever("\t");
            break;
          case "uc":
            estado.uc = Math.max(0, parametro ?? 1);
            break;
          case "u": {
            const p = parametro ?? 0;
            reservaAPular = 0;
            saida.push(String.fromCharCode(p < 0 ? p + 65536 : p));
            reservaAPular = estado.uc;
            break;
          }
          default:
            if (SIMBOLOS_RTF[nome]) escrever(SIMBOLOS_RTF[nome]);
        }
        continue;
      }
      inicioDeGrupo = false;
      const prox = s[i + 1];
      if (prox === "'") {
        const byte = parseInt(s.substr(i + 2, 2), 16);
        i += 4;
        if (!Number.isNaN(byte)) escrever(caractereCp1252(byte));
        continue;
      }
      i += 2;
      if (prox === "*") estado.pular = true; // destino que o leitor pode ignorar
      else if (prox === "\\" || prox === "{" || prox === "}") escrever(prox);
      else if (prox === "~") escrever(" ");
      else if (prox === "_") escrever("-");
      else if ((prox === "\n" || prox === "\r") && !estado.pular) saida.push("\n");
      continue;
    }
    i++;
    if (c === "\r" || c === "\n") continue;
    inicioDeGrupo = false;
    escrever(c);
  }
  return arrumarLinhas([...pronto, ...saida].join("").split("\n").map(semBarraNoFim).join("\n"));
}

function lerRtf(bytes: Uint8Array): LeituraInterna {
  const texto = textoDoRtf(bytes);
  if (!texto) return semLeitura(MOTIVO.semTexto);
  return { tipo: "texto", texto, descricao: `Documento RTF, ${paginas(estimarPaginas(texto))} aprox.` };
}

/* ------------------------------------------------------------------------ */
/* XML (Office e LibreOffice)                                                 */
/* ------------------------------------------------------------------------ */

interface VisitanteXml {
  abre(nome: string, atributos: string, vazio: boolean): void;
  fecha(nome: string): void;
  texto(texto: string): void;
}

const NOME_DA_TAG = /(\/?)([A-Za-z_][\w.:-]{0,127})/y;

/** Onde está o ">" que fecha a tag, fora das aspas; -1 se não houver antes de `ate`. */
function fimDaTag(xml: string, desde: number, ate: number): number {
  let aspas = 0;
  for (let i = desde; i < ate; i++) {
    const c = xml.charCodeAt(i);
    if (aspas) {
      if (c === aspas) aspas = 0;
    } else if (c === 0x22 || c === 0x27) aspas = c;
    else if (c === 0x3e) return i;
  }
  return -1;
}

/**
 * Percorre o XML sem montar a árvore (no servidor não há DOMParser). Passa uma
 * vez só por cada trecho, mesmo malformado: uma tag vai no máximo até o "<"
 * seguinte (que o XML não permite dentro dela, nem entre aspas), e a busca por
 * um fecho que não existe não se repete.
 */
function percorrerXml(xml: string, visitante: VisitanteXml): void {
  const ultimoFecho = xml.lastIndexOf(">");
  let haFimDeComentario = true;
  let haFimDeCdata = true;
  let i = 0;
  while (i < xml.length) {
    if (xml[i] !== "<") {
      const proxima = xml.indexOf("<", i);
      const fim = proxima < 0 ? xml.length : proxima;
      visitante.texto(decodificarEntidades(xml.slice(i, fim)));
      i = fim;
      continue;
    }
    if (haFimDeComentario && xml.startsWith("<!--", i)) {
      const fim = xml.indexOf("-->", i + 4);
      if (fim >= 0) {
        i = fim + 3;
        continue;
      }
      haFimDeComentario = false;
    }
    if (haFimDeCdata && xml.startsWith("<![CDATA[", i)) {
      const fim = xml.indexOf("]]>", i + 9);
      if (fim >= 0) {
        visitante.texto(xml.slice(i + 9, fim));
        i = fim + 3;
        continue;
      }
      haFimDeCdata = false;
    }
    if (xml[i + 1] === "!" || xml[i + 1] === "?") {
      // Declaração (<?xml ...?>, <!DOCTYPE ...>): pula.
      i = ultimoFecho > i ? xml.indexOf(">", i) + 1 : i + 1;
      continue;
    }
    NOME_DA_TAG.lastIndex = i + 1;
    const m = NOME_DA_TAG.exec(xml);
    if (m) {
      const desde = NOME_DA_TAG.lastIndex;
      const proxima = xml.indexOf("<", desde);
      const fim = fimDaTag(xml, desde, proxima < 0 ? xml.length : proxima);
      if (fim >= 0) {
        if (m[1]) visitante.fecha(m[2]);
        else visitante.abre(m[2], xml.slice(desde, fim), fim > desde && xml[fim - 1] === "/");
        i = fim + 1;
        continue;
      }
    }
    i++; // "<" solto: o que vem depois é texto
  }
}

/** Os atributos de cada tag com o nome dado, com ou sem prefixo ("sldId" acha <p:sldId>). */
function atributosDasTags(xml: string, nome: string): string[] {
  const achados: string[] = [];
  percorrerXml(xml, {
    abre(tag, atributos) {
      if (tag === nome || tag.endsWith(`:${nome}`)) achados.push(atributos);
    },
    fecha() {},
    texto() {},
  });
  return achados;
}

function atributo(atributos: string, nome: string): string | null {
  const escapado = nome.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|\\s)${escapado}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(atributos);
  return m ? decodificarEntidades(m[1] ?? m[2] ?? "") : null;
}

/** Os nomes dos elementos de texto no Word (w:) e no PowerPoint (a:). */
interface NomesOoxml {
  p: string;
  t: string;
  tab: ReadonlySet<string>;
  quebra: ReadonlySet<string>;
  hifen: ReadonlySet<string>;
  tbl: string;
  tr: string;
  tc: string;
  /**
   * Elementos cujo conteúdo não é texto do documento: propriedades (onde
   * "w:tab" é a posição de uma tabulação, e não um caractere), a versão
   * reserva de desenhos (repetiria o texto da caixa) e texto movido ou
   * excluído no controle de alterações.
   */
  pular: ReadonlySet<string>;
}

const NOMES_WORD: NomesOoxml = {
  p: "w:p",
  t: "w:t",
  tab: new Set(["w:tab", "w:ptab"]),
  quebra: new Set(["w:br", "w:cr"]),
  hifen: new Set(["w:noBreakHyphen"]),
  tbl: "w:tbl",
  tr: "w:tr",
  tc: "w:tc",
  pular: new Set(["w:pPr", "w:rPr", "w:tblPr", "w:trPr", "w:tcPr", "w:sectPr", "mc:Fallback", "w:moveFrom", "w:del"]),
};

const NOMES_DRAWINGML: NomesOoxml = {
  p: "a:p",
  t: "a:t",
  tab: new Set(),
  quebra: new Set(["a:br"]),
  hifen: new Set(),
  tbl: "a:tbl",
  tr: "a:tr",
  tc: "a:tc",
  pular: new Set(["a:pPr", "a:rPr", "a:endParaRPr", "a:tcPr", "a:tblPr", "mc:Fallback"]),
};

interface TabelaEmMontagem {
  linhas: string[];
  linha: string[] | null;
  celula: string[] | null;
}

/** Uma célula numa linha só, para não quebrar o "célula | célula". */
function umaLinha(s: string): string {
  return s
    .replace(/\s+/g, (espacos) => (/[\r\n]/.test(espacos) ? " " : espacos))
    .replace(/[ \t]+/g, " ")
    .trim();
}

function fecharCelula(t: TabelaEmMontagem): void {
  if (t.celula && t.linha) t.linha.push(umaLinha(t.celula.filter((p) => p.trim()).join(" ")));
  t.celula = null;
}

function fecharLinha(t: TabelaEmMontagem): string | null {
  const celulas = t.linha;
  t.linha = null;
  if (!celulas) return null;
  while (celulas.length && !celulas[celulas.length - 1]) celulas.pop();
  return celulas.length ? celulas.join(" | ") : null;
}

/**
 * Parágrafos e tabelas de um XML do Office (Word ou slide), na ordem em que
 * aparecem. Cada linha de tabela vira "célula | célula"; tabela dentro de
 * célula entra na célula, com as linhas separadas por " / ".
 */
function extrairOoxml(xml: string, n: NomesOoxml): { linhas: string[]; tabelas: number } {
  const linhas: string[] = [];
  const paragrafos: string[] = [];
  const tabelas: TabelaEmMontagem[] = [];
  let totalDeTabelas = 0;
  /** Tabelas abertas além do teto de aninhamento: o texto delas segue na célula de fora. */
  let fundasDemais = 0;
  let pular: { nome: string; profundidade: number } | null = null;
  let emTexto = 0;
  const acrescentar = (s: string) => {
    if (paragrafos.length) paragrafos[paragrafos.length - 1] += s;
  };
  const destino = (s: string) => {
    const t = tabelas[tabelas.length - 1];
    if (t?.celula) t.celula.push(s);
    else linhas.push(s);
  };
  const terminarTabela = () => {
    const t = tabelas.pop();
    if (!t) return;
    fecharCelula(t);
    const ultima = fecharLinha(t);
    if (ultima) t.linhas.push(ultima);
    const externa = tabelas[tabelas.length - 1];
    if (externa?.celula) externa.celula.push(t.linhas.join(" / "));
    else linhas.push("", ...t.linhas, "");
  };
  percorrerXml(xml, {
    abre(nome, _atributos, vazio) {
      if (pular) {
        if (nome === pular.nome && !vazio) pular.profundidade++;
        return;
      }
      if (n.pular.has(nome)) {
        if (!vazio) pular = { nome, profundidade: 1 };
        return;
      }
      if (nome === n.t) {
        if (!vazio) emTexto++;
      } else if (nome === n.p) {
        if (vazio) destino("");
        else paragrafos.push("");
      } else if (n.tab.has(nome)) acrescentar("\t");
      else if (n.quebra.has(nome)) acrescentar("\n");
      else if (n.hifen.has(nome)) acrescentar("-");
      else if (nome === n.tbl) {
        if (vazio) return;
        totalDeTabelas++;
        if (tabelas.length >= MAX_TABELAS_ANINHADAS) fundasDemais++;
        else tabelas.push({ linhas: [], linha: null, celula: null });
      } else if (!fundasDemais) {
        const t = tabelas[tabelas.length - 1];
        if (!t) return;
        if (nome === n.tr) {
          t.linha = [];
          if (vazio) fecharLinha(t);
        } else if (nome === n.tc) {
          t.celula = [];
          if (vazio) fecharCelula(t);
        }
      }
    },
    fecha(nome) {
      if (pular) {
        if (nome === pular.nome && --pular.profundidade === 0) pular = null;
        return;
      }
      if (nome === n.t) emTexto = Math.max(0, emTexto - 1);
      else if (nome === n.p) {
        const texto = paragrafos.pop();
        if (texto !== undefined) destino(texto);
      } else if (nome === n.tbl) {
        if (fundasDemais) fundasDemais--;
        else terminarTabela();
      } else if (!fundasDemais) {
        const t = tabelas[tabelas.length - 1];
        if (!t) return;
        if (nome === n.tc) fecharCelula(t);
        else if (nome === n.tr) {
          const linha = fecharLinha(t);
          if (linha) t.linhas.push(linha);
        }
      }
    },
    texto(s) {
      if (!pular && emTexto > 0) acrescentar(s);
    },
  });
  // XML truncado: o que ficou aberto ainda conta.
  while (paragrafos.length) destino(paragrafos.pop() ?? "");
  while (tabelas.length) terminarTabela();
  return { linhas, tabelas: totalDeTabelas };
}

/** Elementos do LibreOffice que não são texto do documento: comentários, alterações excluídas e notas do apresentador. */
const PULAR_ODF = new Set(["office:annotation", "text:tracked-changes", "presentation:notes", "office:forms"]);

interface TabelaOdf extends TabelaEmMontagem {
  nome: string;
  repeticaoDaLinha: number;
  repeticaoDaCelula: number;
  linhasAMais: number;
  colunasAMais: boolean;
}

interface BlocoOdf {
  nome: string;
  linhas: string[];
  linhasAMais: number;
  colunasAMais: boolean;
}

function repeticao(atributos: string, nome: string): number {
  const n = Number(atributo(atributos, nome));
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

/**
 * Texto do content.xml do LibreOffice. No texto (odt), parágrafos e tabelas na
 * ordem; na planilha (ods), cada tabela é uma aba; na apresentação (odp),
 * cada página é um slide. As células repetidas (o LibreOffice guarda "esta
 * célula, 1.000 vezes") respeitam os tetos de linhas e colunas.
 */
function extrairOdf(xml: string, modo: "odt" | "ods" | "odp", orcamento: Orcamento): { linhas: string[]; abas: BlocoOdf[]; slides: string[][] } {
  const linhas: string[] = [];
  const abas: BlocoOdf[] = [];
  const slides: string[][] = [];
  const paragrafos: string[] = [];
  const tabelas: TabelaOdf[] = [];
  let fundasDemais = 0;
  let pular: { nome: string; profundidade: number } | null = null;

  const destino = (s: string) => {
    const t = tabelas[tabelas.length - 1];
    if (t?.celula) t.celula.push(s);
    else if (modo === "odp" && slides.length) slides[slides.length - 1].push(s);
    else linhas.push(s);
  };
  const acrescentar = (s: string) => {
    if (paragrafos.length) paragrafos[paragrafos.length - 1] += s;
  };
  const terminarCelula = (t: TabelaOdf) => {
    if (!t.celula || !t.linha) {
      t.celula = null;
      return;
    }
    const valor = umaLinha(t.celula.filter((p) => p.trim()).join(" "));
    t.celula = null;
    for (let k = 0; k < t.repeticaoDaCelula; k++) {
      if (t.linha.length >= MAX_COLUNAS) {
        if (valor) t.colunasAMais = true;
        break;
      }
      t.linha.push(valor);
    }
  };
  const terminarLinha = (t: TabelaOdf) => {
    terminarCelula(t);
    const celulas = t.linha ?? [];
    let texto: string | null = null;
    for (let k = 0; k < t.repeticaoDaLinha; k++) {
      if (!celulas.some(Boolean)) break; // linha vazia não se repete: o LibreOffice repete milhares delas até o fim da aba
      if (t.linhas.length >= MAX_LINHAS_POR_ABA || !cabeNoTexto(orcamento, celulas)) {
        t.linhasAMais += t.repeticaoDaLinha - k;
        break;
      }
      texto ??= fecharLinha(t) ?? "";
      t.linhas.push(texto);
    }
    t.linha = null;
  };
  const terminarTabela = () => {
    const t = tabelas.pop();
    if (!t) return;
    if (t.linha) terminarLinha(t);
    const externa = tabelas[tabelas.length - 1];
    if (externa?.celula) externa.celula.push(t.linhas.join(" / "));
    else if (modo === "ods") abas.push({ nome: t.nome, linhas: t.linhas, linhasAMais: t.linhasAMais, colunasAMais: t.colunasAMais });
    else for (const l of ["", ...t.linhas, ""]) destino(l);
  };

  percorrerXml(xml, {
    abre(nome, atributos, vazio) {
      if (pular) {
        if (nome === pular.nome && !vazio) pular.profundidade++;
        return;
      }
      if (PULAR_ODF.has(nome)) {
        if (!vazio) pular = { nome, profundidade: 1 };
        return;
      }
      const t = tabelas[tabelas.length - 1];
      switch (nome) {
        case "text:p":
        case "text:h":
          if (vazio) destino("");
          else paragrafos.push("");
          break;
        case "text:s":
          acrescentar(" ".repeat(Math.min(repeticao(atributos, "text:c"), 100)));
          break;
        case "text:tab":
          acrescentar("\t");
          break;
        case "text:line-break":
          acrescentar("\n");
          break;
        case "draw:page":
          if (modo === "odp") slides.push([]);
          break;
        case "table:table":
          if (tabelas.length >= MAX_TABELAS_ANINHADAS) {
            if (!vazio) fundasDemais++;
            break;
          }
          tabelas.push({
            nome: atributo(atributos, "table:name") ?? `Tabela ${abas.length + 1}`,
            linhas: [],
            linha: null,
            celula: null,
            repeticaoDaLinha: 1,
            repeticaoDaCelula: 1,
            linhasAMais: 0,
            colunasAMais: false,
          });
          if (vazio) terminarTabela();
          break;
        case "table:table-row":
          if (!t || fundasDemais) break;
          t.linha = [];
          t.repeticaoDaLinha = repeticao(atributos, "table:number-rows-repeated");
          if (vazio) terminarLinha(t);
          break;
        case "table:table-cell":
        case "table:covered-table-cell":
          if (!t || fundasDemais) break;
          t.celula = [];
          t.repeticaoDaCelula = repeticao(atributos, "table:number-columns-repeated");
          if (vazio) terminarCelula(t);
          break;
      }
    },
    fecha(nome) {
      if (pular) {
        if (nome === pular.nome && --pular.profundidade === 0) pular = null;
        return;
      }
      const t = tabelas[tabelas.length - 1];
      switch (nome) {
        case "text:p":
        case "text:h": {
          const texto = paragrafos.pop();
          if (texto !== undefined) destino(texto.trim());
          break;
        }
        case "table:table":
          if (fundasDemais) fundasDemais--;
          else terminarTabela();
          break;
        case "table:table-row":
          if (t && !fundasDemais) terminarLinha(t);
          break;
        case "table:table-cell":
        case "table:covered-table-cell":
          if (t && !fundasDemais) terminarCelula(t);
          break;
      }
    },
    texto(s) {
      // No LibreOffice, espaço em sequência no XML vale um só; os extras vêm em <text:s>.
      if (!pular && paragrafos.length) acrescentar(s.replace(/\s+/g, " "));
    },
  });
  while (paragrafos.length) destino((paragrafos.pop() ?? "").trim());
  while (tabelas.length) terminarTabela();
  return { linhas, abas, slides };
}

/* ------------------------------------------------------------------------ */
/* ZIP e os formatos que são ZIP por dentro                                   */
/* ------------------------------------------------------------------------ */

/**
 * Descompacta uma entrada pelo fluxo, contando os bytes: passou do orçamento
 * (ou do teto da entrada), para na hora. Ler a entrada inteira de uma vez
 * deixaria uma "bomba" encher a memória antes de qualquer conferência.
 */
function descompactar(entrada: JSZip.JSZipObject, orcamento: Orcamento, teto = Infinity): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const partes: Buffer[] = [];
    let total = 0;
    let encerrado = false;
    const fluxo = entrada.nodeStream("nodebuffer");
    const parar = (erro: unknown) => {
      if (encerrado) return;
      encerrado = true;
      fluxo.pause();
      fluxo.removeAllListeners("data");
      (fluxo as unknown as { destroy?: () => void }).destroy?.();
      reject(erro);
    };
    fluxo.on("data", (parte: Buffer) => {
      if (encerrado) return;
      total += parte.length;
      orcamento.restante -= parte.length;
      if (orcamento.restante < 0) return parar(new LimiteExcedido());
      if (total > teto) return parar(new ErroDeLeitura(MOTIVO.corrompido));
      partes.push(parte);
    });
    fluxo.on("error", parar);
    fluxo.on("end", () => {
      if (encerrado) return;
      encerrado = true;
      resolve(Buffer.concat(partes, total));
    });
  });
}

async function abrirZip(bytes: Uint8Array): Promise<JSZip> {
  try {
    return await JSZip.loadAsync(bytes);
  } catch (erro) {
    if (erro instanceof Error && /encrypt/i.test(erro.message)) throw new ErroDeLeitura(MOTIVO.zipComSenha);
    throw erro;
  }
}

function arquivosDoZip(zip: JSZip): JSZip.JSZipObject[] {
  return Object.values(zip.files).filter((e) => !e.dir);
}

function entradaDoZip(zip: JSZip, caminho: string): JSZip.JSZipObject | null {
  return zip.file(caminho) ?? zip.file(`/${caminho}`) ?? null;
}

async function textoDaEntrada(zip: JSZip, caminho: string, orcamento: Orcamento): Promise<string | null> {
  const entrada = entradaDoZip(zip, caminho);
  return entrada ? decodificarTexto(await descompactar(entrada, orcamento)) : null;
}

/**
 * O tamanho descompactado que o ZIP declara, só para a lista. O JSZip não o
 * publica; vem do campo interno `_data`, estável na versão 3. Sem ele, a
 * entrada é listada sem tamanho. (O limite de verdade é o da descompactação.)
 */
function tamanhoDeclarado(entrada: JSZip.JSZipObject): number | null {
  const dados = (entrada as unknown as { _data?: { uncompressedSize?: unknown } })._data;
  return typeof dados?.uncompressedSize === "number" ? dados.uncompressedSize : null;
}

/** Caminho com ".." ou absoluto: no ZIP, serve para escrever fora da pasta ("zip slip"). */
function caminhoSuspeito(caminho: string): boolean {
  return /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(caminho) || /^[\\/]/.test(caminho) || /^[a-zA-Z]:/.test(caminho);
}

type Pacote = "docx" | "xlsx" | "xlsb" | "pptx" | "odt" | "ods" | "odp" | "zip";

/** A parte principal do pacote do Office, pela relação "officeDocument" em _rels/.rels. */
async function partePrincipal(zip: JSZip, orcamento: Orcamento): Promise<string | null> {
  const rels = await textoDaEntrada(zip, "_rels/.rels", orcamento);
  if (!rels) return null;
  for (const relacao of atributosDasTags(rels, "Relationship")) {
    const tipo = atributo(relacao, "Type");
    const alvo = atributo(relacao, "Target");
    if (tipo?.endsWith("/officeDocument") && alvo) return alvo.replace(/^\//, "");
  }
  return null;
}

/** O que o ZIP é por dentro, pelo conteúdo: um .docx renomeado para .doc continua sendo lido. */
async function tipoDoPacote(zip: JSZip, orcamento: Orcamento): Promise<{ pacote: Pacote; principal: string | null }> {
  const mimetype = entradaDoZip(zip, "mimetype");
  if (mimetype) {
    let tipo = "";
    try {
      tipo = decodificarTexto(await descompactar(mimetype, orcamento, 256)).trim();
    } catch (erro) {
      if (erro instanceof LimiteExcedido) throw erro;
    }
    if (tipo.startsWith("application/vnd.oasis.opendocument.text")) return { pacote: "odt", principal: null };
    if (tipo.startsWith("application/vnd.oasis.opendocument.spreadsheet")) return { pacote: "ods", principal: null };
    if (tipo.startsWith("application/vnd.oasis.opendocument.presentation")) return { pacote: "odp", principal: null };
  }
  const principal = entradaDoZip(zip, "_rels/.rels") ? await partePrincipal(zip, orcamento) : null;
  if (principal?.startsWith("word/") || entradaDoZip(zip, "word/document.xml")) {
    return { pacote: "docx", principal: principal?.startsWith("word/") ? principal : "word/document.xml" };
  }
  if (entradaDoZip(zip, "xl/workbook.xml")) return { pacote: "xlsx", principal: null };
  if (entradaDoZip(zip, "xl/workbook.bin")) return { pacote: "xlsb", principal: null };
  if (entradaDoZip(zip, "ppt/presentation.xml") || arquivosDoZip(zip).some((e) => /^\/?ppt\/slides\/slide\d+\.xml$/.test(e.name))) {
    return { pacote: "pptx", principal: null };
  }
  return { pacote: "zip", principal: null };
}

async function lerZip(extensao: string, bytes: Uint8Array, ctx: Contexto): Promise<LeituraInterna> {
  const zip = await abrirZip(bytes);
  // Quem envia um .zip quer o pacote como pacote, mesmo que dentro haja uma pasta "word/".
  const { pacote, principal } = extensao === "zip" ? { pacote: "zip" as const, principal: null } : await tipoDoPacote(zip, ctx.orcamento);
  switch (pacote) {
    case "docx":
      return lerDocx(zip, principal ?? "word/document.xml", ctx.orcamento);
    case "xlsx":
      return lerXlsx(zip, bytes, ctx.orcamento);
    case "xlsb":
      return semLeitura(MOTIVO.xlsb);
    case "pptx":
      return lerPptx(zip, ctx.orcamento);
    case "odt":
    case "ods":
    case "odp":
      return lerOdf(zip, pacote, ctx.orcamento);
    case "zip":
      return ctx.nivel === 0 ? lerZipComoPacote(zip, ctx) : semLeitura(MOTIVO.zipNoZip);
  }
}

function estimarPaginas(texto: string): number {
  return Math.max(1, Math.ceil(texto.length / CARACTERES_POR_PAGINA));
}

function paginas(n: number): string {
  return plural(n, "página", "páginas");
}

/** Linhas do documento, sem as linhas em branco repetidas. */
function juntarLinhas(linhas: readonly string[]): string {
  return arrumarLinhas(linhas.join("\n"));
}

async function lerDocx(zip: JSZip, principal: string, orcamento: Orcamento): Promise<LeituraInterna> {
  const xml = await textoDaEntrada(zip, principal, orcamento);
  if (xml === null) throw new ErroDeLeitura(MOTIVO.corrompido);
  const { linhas, tabelas } = extrairOoxml(xml, NOMES_WORD);
  const texto = juntarLinhas(linhas);
  if (!texto) return semLeitura(MOTIVO.semTexto);
  // O Word guarda o número de páginas da última vez que salvou; sem ele, estima pelo tamanho do texto.
  const app = await textoDaEntrada(zip, "docProps/app.xml", orcamento).catch((erro) => {
    if (erro instanceof LimiteExcedido) throw erro;
    return null;
  });
  const declaradas = Number(/<(?:\w+:)?Pages>(\d+)<\/(?:\w+:)?Pages>/.exec(app ?? "")?.[1]);
  const n = declaradas > 0 ? declaradas : estimarPaginas(texto);
  const comTabelas = tabelas ? `, com ${plural(tabelas, "tabela", "tabelas")}` : "";
  return { tipo: "texto", texto, descricao: `Documento do Word, ${paginas(n)} aprox.${comTabelas}` };
}

/**
 * A ordem dos slides é a da apresentação (ppt/presentation.xml), que pode
 * diferir da numeração dos arquivos quando os slides foram reordenados. Sem
 * ela, vale a numeração (slide2 antes de slide10).
 */
async function ordemDosSlides(zip: JSZip, orcamento: Orcamento): Promise<string[]> {
  const nomes = arquivosDoZip(zip)
    .map((e) => e.name.replace(/^\//, ""))
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
  const apresentacao = await textoDaEntrada(zip, "ppt/presentation.xml", orcamento);
  const rels = await textoDaEntrada(zip, "ppt/_rels/presentation.xml.rels", orcamento);
  if (!apresentacao || !rels) return nomes;
  const alvos = new Map<string, string>();
  for (const relacao of atributosDasTags(rels, "Relationship")) {
    const id = atributo(relacao, "Id");
    const alvo = atributo(relacao, "Target");
    if (id && alvo) alvos.set(id, alvo.startsWith("/") ? alvo.slice(1) : `ppt/${alvo}`.replace(/\/\.\//g, "/"));
  }
  const ordem: string[] = [];
  // Cada slide entra uma vez, por mais que a lista o repita.
  const aLer = new Set(nomes);
  for (const item of atributosDasTags(apresentacao, "sldId")) {
    const alvo = alvos.get(atributo(item, "r:id") ?? "");
    if (alvo && aLer.delete(alvo)) ordem.push(alvo);
  }
  return ordem.length ? ordem : nomes;
}

async function lerPptx(zip: JSZip, orcamento: Orcamento): Promise<LeituraInterna> {
  const slides = await ordemDosSlides(zip, orcamento);
  if (!slides.length) throw new ErroDeLeitura(MOTIVO.corrompido);
  const blocos: string[] = [];
  let comTexto = false;
  for (const [i, caminho] of slides.entries()) {
    const xml = (await textoDaEntrada(zip, caminho, orcamento)) ?? "";
    const texto = juntarLinhas(extrairOoxml(xml, NOMES_DRAWINGML).linhas);
    if (texto) comTexto = true;
    blocos.push(`Slide ${i + 1}:${texto ? `\n${texto}` : " (sem texto)"}`);
  }
  if (!comTexto) return semLeitura(MOTIVO.semTexto);
  return { tipo: "texto", texto: blocos.join("\n\n"), descricao: `Apresentação do PowerPoint com ${plural(slides.length, "slide", "slides")}` };
}

/** "Resumo, Materiais, Mão de obra", com no máximo dez nomes. */
function listaDeNomes(nomes: readonly string[], maximo = 10): string {
  const mostrados = nomes.slice(0, maximo).map(nomeLimpo).join(", ");
  return nomes.length > maximo ? `${mostrados} e mais ${nomes.length - maximo}` : mostrados;
}

function blocoDaAba(nome: string, linhas: readonly string[], linhasAMais: number, colunasAMais: boolean, oculta = false): string {
  const partes = [`Aba: ${nomeLimpo(nome)}${oculta ? " (oculta)" : ""}`];
  partes.push(...(linhas.length ? linhas : ["(vazia)"]));
  if (linhasAMais) partes.push(`[mais ${plural(linhasAMais, "linha não lida", "linhas não lidas")} nesta aba]`);
  if (colunasAMais) partes.push(`[as colunas depois da ${MAX_COLUNAS}ª não foram lidas]`);
  return partes.join("\n");
}

async function lerOdf(zip: JSZip, modo: "odt" | "ods" | "odp", orcamento: Orcamento): Promise<LeituraInterna> {
  const xml = await textoDaEntrada(zip, "content.xml", orcamento);
  if (xml === null) throw new ErroDeLeitura(MOTIVO.corrompido);
  const { linhas, abas, slides } = extrairOdf(xml, modo, orcamento);
  if (modo === "ods") {
    if (!abas.some((a) => a.linhas.length)) return semLeitura(MOTIVO.planilhaVazia);
    return {
      tipo: "texto",
      texto: abas.map((a) => blocoDaAba(a.nome, a.linhas, a.linhasAMais, a.colunasAMais)).join("\n\n"),
      descricao: `Planilha do LibreOffice com ${plural(abas.length, "aba", "abas")}: ${listaDeNomes(abas.map((a) => a.nome))}`,
    };
  }
  if (modo === "odp") {
    const blocos = slides.map((s, i) => {
      const texto = juntarLinhas(s);
      return `Slide ${i + 1}:${texto ? `\n${texto}` : " (sem texto)"}`;
    });
    if (!slides.some((s) => juntarLinhas(s))) return semLeitura(MOTIVO.semTexto);
    return { tipo: "texto", texto: blocos.join("\n\n"), descricao: `Apresentação do LibreOffice com ${plural(slides.length, "slide", "slides")}` };
  }
  const texto = juntarLinhas(linhas);
  if (!texto) return semLeitura(MOTIVO.semTexto);
  const meta = await textoDaEntrada(zip, "meta.xml", orcamento).catch((erro) => {
    if (erro instanceof LimiteExcedido) throw erro;
    return null;
  });
  const declaradas = Number(atributo(atributosDasTags(meta ?? "", "document-statistic")[0] ?? "", "meta:page-count"));
  const n = declaradas > 0 ? declaradas : estimarPaginas(texto);
  return { tipo: "texto", texto, descricao: `Documento do LibreOffice, ${paginas(n)} aprox.` };
}

/* ------------------------------------------------------------------------ */
/* Excel                                                                      */
/* ------------------------------------------------------------------------ */

/*
 * Partes da aba que o exceljs não precisa montar para dar os valores. Pular
 * desenhos também evita um erro conhecido do exceljs com imagens ancoradas. As
 * mesclagens e as colunas são declaradas por intervalo, e uma linha do arquivo
 * vale por bilhões de células.
 */
const NOS_IGNORADOS_XLSX = [
  "mergeCells", "cols",
  "dataValidations", "conditionalFormatting", "extLst", "picture", "drawing", "headerFooter", "pageSetup",
  "printOptions", "pageMargins", "rowBreaks", "hyperlinks", "sheetProtection",
];

const dois = (n: number) => String(n).padStart(2, "0");

/** dd/mm/aaaa (com hh:mm quando há horário). O Excel guarda as datas sem fuso; o exceljs as entrega em UTC. */
function dataDaPlanilha(d: Date): string {
  if (Number.isNaN(d.getTime())) return "";
  const hora = d.getUTCHours();
  const minuto = d.getUTCMinutes();
  const horario = hora || minuto ? `${dois(hora)}:${dois(minuto)}` : "";
  // Horário sem data: o Excel o guarda como fração do dia zero, 30/12/1899.
  if (d.getUTCFullYear() === 1899 && d.getUTCMonth() === 11 && d.getUTCDate() >= 30) return horario || "00:00";
  const data = `${dois(d.getUTCDate())}/${dois(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return horario ? `${data} ${horario}` : data;
}

/** Número de série do Excel (dias desde 30/12/1899) para data. */
function serialParaData(serial: number): Date {
  return new Date(Math.round((serial - 25569) * 86_400_000));
}

/** Número no padrão brasileiro: vírgula decimal e, se pedido, ponto de milhar. */
function decimalBr(v: number, casas: number | null, agrupar = false): string {
  const s = casas === null ? String(Number(v.toPrecision(12))) : v.toFixed(Math.min(casas, 20));
  if (/e/i.test(s)) return s.replace(".", ",");
  const [inteira, fracao] = s.split(".");
  const negativo = inteira.startsWith("-");
  let digitos = negativo ? inteira.slice(1) : inteira;
  if (agrupar) digitos = digitos.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negativo ? "-" : ""}${digitos}${fracao ? `,${fracao}` : ""}`;
}

/** Casas decimais do formato ("0.00" = 2); null quando o formato não fixa (Geral). */
function casasDoFormato(formato: string): number | null {
  if (!/[0#?]/.test(formato)) return null;
  const m = /\.([0#?]+)/.exec(formato);
  return m ? m[1].length : 0;
}

/**
 * O número como a planilha o mostra: data quando o formato é de data,
 * percentual, moeda e casas decimais do formato. Sem formato, o valor
 * inteiro, sem o ruído de ponto flutuante (0,1 + 0,2).
 */
function numeroDaPlanilha(v: number, numFmt = ""): string {
  if (!Number.isFinite(v)) return String(v);
  const formato = numFmt.split(";")[0] ?? "";
  const semLiterais = formato.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
  if (/[dmyh]/i.test(semLiterais) && !/^general$/i.test(semLiterais.trim())) return dataDaPlanilha(serialParaData(v));
  const casas = casasDoFormato(semLiterais);
  if (semLiterais.includes("%")) return `${decimalBr(v * 100, casas)}%`;
  if (/R\$/.test(formato)) return `R$ ${decimalBr(v, casas ?? 2, true)}`;
  return decimalBr(v, casas, /#,#|0,0/.test(semLiterais));
}

function textoDoValor(v: ExcelJS.CellValue, numFmt: string | undefined): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number") return numeroDaPlanilha(v, numFmt);
  if (typeof v === "string") return umaLinha(v);
  if (typeof v === "boolean") return v ? "VERDADEIRO" : "FALSO";
  if (v instanceof Date) return dataDaPlanilha(v);
  if ("richText" in v) return umaLinha(v.richText.map((r) => r.text).join(""));
  // Fórmula: vale o resultado calculado que o Excel guardou, não a fórmula.
  if ("formula" in v || "sharedFormula" in v) return textoDoValor(v.result ?? null, numFmt);
  if ("error" in v) return String(v.error);
  if ("hyperlink" in v) {
    const texto: unknown = (v as { text?: unknown }).text;
    if (typeof texto === "string") return umaLinha(texto);
    if (texto && typeof texto === "object" && "richText" in texto) {
      return umaLinha((texto as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join(""));
    }
    return "";
  }
  return "";
}

/** O que se usa do que o exceljs interpretou do arquivo (a declaração de tipos dele não descreve isto). */
interface CelulaDoXlsx {
  address?: string;
  type: ExcelJS.ValueType;
  value?: ExcelJS.CellValue;
  result?: ExcelJS.CellFormulaValue["result"];
  style?: { numFmt?: string };
}
interface AbaDoXlsx {
  id?: number;
  name?: string;
  state?: string;
  rows: { number: number; cells: CelulaDoXlsx[] }[];
}
interface ModeloDoXlsx {
  sheets?: { id: number }[];
  worksheets: AbaDoXlsx[];
}

/**
 * As abas como estão no arquivo. O exceljs lê o XML e só no fim, ao atribuir
 * `model`, monta a pasta de trabalho — e é ali que intervalos viram células e
 * uma linha de número alto vira uma lista desse tamanho. A leitura fica com o
 * modelo e dispensa a montagem: os nomes definidos nem chegam a ser vistos.
 */
async function modeloDoXlsx(bytes: Uint8Array): Promise<AbaDoXlsx[]> {
  const livro = new ExcelJS.Workbook();
  let modelo: ModeloDoXlsx | undefined;
  Object.defineProperty(livro, "model", { set: (m: ModeloDoXlsx) => (modelo = m) });
  // A declaração do exceljs chama de "Buffer" um ArrayBuffer; o JSZip, por dentro dele, aceita os dois.
  await livro.xlsx.load(new Uint8Array(bytes).buffer, { ignoreNodes: NOS_IGNORADOS_XLSX });
  if (!modelo) throw new ErroDeLeitura(MOTIVO.corrompido);
  // Na ordem da pasta de trabalho, que pode não ser a dos arquivos.
  const porId = new Map(modelo.worksheets.map((a) => [a.id, a]));
  return (modelo.sheets ?? []).flatMap((s) => porId.get(s.id) ?? []);
}

/** As linhas pela numeração, que é a ordem em que o Excel as mostra. */
function linhasDaAba(aba: AbaDoXlsx): CelulaDoXlsx[][] {
  const porNumero = new Map<number, CelulaDoXlsx[]>();
  for (const { number, cells } of aba.rows) {
    if (!(Number.isInteger(number) && number >= 1 && number <= MAX_LINHA_DO_EXCEL)) throw new ErroDeLeitura(MOTIVO.corrompido);
    porNumero.set(number, cells);
  }
  return [...porNumero].sort(([a], [b]) => a - b).map(([, celulas]) => celulas);
}

/** "AB12" → 28. Sem endereço, a célula é a seguinte à anterior. */
function colunaDaCelula(endereco: string | undefined, anterior: number): number {
  const letras = endereco === undefined ? null : /^[A-Z]{1,3}(?=\d)/.exec(endereco)?.[0];
  if (letras === undefined) throw new ErroDeLeitura(MOTIVO.corrompido);
  const coluna = letras === null ? anterior + 1 : [...letras].reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0);
  if (coluna > MAX_COLUNA_DO_EXCEL) throw new ErroDeLeitura(MOTIVO.corrompido);
  return coluna;
}

/**
 * O exceljs passa cada formato de número por expressões que, com muitos
 * colchetes abertos, relê o formato a cada um — e repete em cada célula. O
 * Excel aceita 255 caracteres e usa poucos colchetes ("[Red]", "[$R$-416]").
 */
function temFormatoAbusivo(estilos: string): boolean {
  for (const m of estilos.matchAll(/\bformatCode\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const formato = decodificarEntidades(m[1] ?? m[2]);
    if (formato.length > 500 || formato.split("[").length > 20) return true;
  }
  return false;
}

async function lerXlsx(zip: JSZip, bytes: Uint8Array, orcamento: Orcamento): Promise<LeituraInterna> {
  // O exceljs descompacta o arquivo inteiro por conta própria, sem teto. Antes
  // de entregar o arquivo a ele, cada parte é descompactada aqui, pelo fluxo e
  // contra o limite, e descartada: uma "bomba" para aqui, e não lá.
  for (const entrada of arquivosDoZip(zip)) {
    const conteudo = await descompactar(entrada, orcamento);
    if (/^\/?xl\/styles\.xml$/.test(entrada.name) && temFormatoAbusivo(decodificarTexto(conteudo))) throw new ErroDeLeitura(MOTIVO.corrompido);
  }
  const abas = await modeloDoXlsx(bytes);

  // O mesmo texto pode estar em milhares de células: ele é arrumado uma vez só.
  const arrumados = new Map<unknown, string>();
  const textoDaCelula = (c: CelulaDoXlsx): string => {
    const valor = c.type === ExcelJS.ValueType.Formula ? c.result : c.value;
    // O resultado zero, falso ou vazio de uma fórmula sai em branco.
    if (valor === undefined || valor === null || (c.type === ExcelJS.ValueType.Formula && !valor)) return "";
    const repetivel = typeof valor === "string" ? valor.length > 200 : typeof valor === "object" && "richText" in valor;
    if (!repetivel) return textoDoValor(valor, c.style?.numFmt);
    let texto = arrumados.get(valor);
    if (texto === undefined) {
      texto = textoDoValor(valor, c.style?.numFmt).slice(0, MAX_CARACTERES_DA_CELULA);
      arrumados.set(valor, texto);
    }
    return texto;
  };

  const blocos: string[] = [];
  const nomes: string[] = [];
  let comDados = false;
  for (const aba of abas) {
    const nome = aba.name ?? "";
    nomes.push(nome);
    const linhas: string[] = [];
    let linhasAMais = 0;
    let colunasAMais = false;
    for (const celulasDaLinha of linhasDaAba(aba)) {
      const valores: string[] = [];
      let coluna = 0;
      for (const celula of celulasDaLinha) {
        // "Merge" é a célula sem valor nem estilo; não ocupa lugar.
        if (celula.type === ExcelJS.ValueType.Merge) continue;
        coluna = colunaDaCelula(celula.address, coluna);
        const texto = textoDaCelula(celula);
        if (coluna <= MAX_COLUNAS) valores[coluna - 1] = texto;
        else if (texto) colunasAMais = true;
      }
      const celulas = Array.from(valores, (v) => v ?? "");
      while (celulas.length && !celulas[celulas.length - 1]) celulas.pop();
      if (!celulas.length) continue;
      if (linhas.length < MAX_LINHAS_POR_ABA && cabeNoTexto(orcamento, celulas)) linhas.push(celulas.join(" | "));
      else linhasAMais++;
    }
    if (linhas.length) comDados = true;
    blocos.push(blocoDaAba(nome, linhas, linhasAMais, colunasAMais, aba.state === "hidden" || aba.state === "veryHidden"));
  }
  if (!comDados) return semLeitura(MOTIVO.planilhaVazia);
  return {
    tipo: "texto",
    texto: blocos.join("\n\n"),
    descricao: `Planilha com ${plural(nomes.length, "aba", "abas")}: ${listaDeNomes(nomes)}`,
  };
}

/* ------------------------------------------------------------------------ */
/* ZIP comum                                                                  */
/* ------------------------------------------------------------------------ */

function tamanhoLegivel(n: number): string {
  if (n < 1024) return plural(n, "byte", "bytes");
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace(".", ",")} KB`;
  return `${(n / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

function quantidades(pdfs: number, imagens: number): string {
  const partes: string[] = [];
  if (pdfs) partes.push(plural(pdfs, "PDF", "PDFs"));
  if (imagens) partes.push(plural(imagens, "imagem", "imagens"));
  return partes.join(" e ");
}

/**
 * O ZIP vira a lista do que há dentro (nome e tamanho) e o texto do que for
 * legível pelos outros formatos deste módulo. ZIP dentro de ZIP não é aberto,
 * e PDF e imagem dentro dele não são lidos: o modelo só os lê como anexo
 * próprio, e a descrição pede que a pessoa os anexe soltos.
 */
async function lerZipComoPacote(zip: JSZip, ctx: Contexto): Promise<LeituraInterna> {
  const entradas: JSZip.JSZipObject[] = [];
  let ignoradas = 0;
  for (const e of arquivosDoZip(zip)) {
    // O JSZip já limpa o ".." do nome, mas guarda o original: é ele que denuncia o caminho suspeito.
    if (caminhoSuspeito(e.unsafeOriginalName ?? e.name)) ignoradas++;
    else entradas.push(e);
  }
  if (!entradas.length) return semLeitura(ignoradas ? "O ZIP só tem itens com caminho inválido; nada foi lido." : "O ZIP está vazio.");

  const listadas = entradas.slice(0, MAX_ENTRADAS_LISTADAS);
  const lista = listadas.map((e) => {
    const tamanho = tamanhoDeclarado(e);
    return `- ${nomeLimpo(e.name)}${tamanho === null ? "" : ` (${tamanhoLegivel(tamanho)})`}`;
  });
  if (entradas.length > listadas.length) lista.push(`- e mais ${plural(entradas.length - listadas.length, "item", "itens")}`);

  const blocos: string[] = [];
  const pdfs: string[] = [];
  const imagens: string[] = [];
  const compactados: string[] = [];
  let tentativas = 0;
  let lidas = 0;
  let deFora = 0;
  let parouNoLimite = false;
  for (const e of listadas) {
    const extensao = extensaoDe(e.name);
    if (extensao === "pdf") pdfs.push(e.name);
    else if (EXTENSOES_IMAGEM.has(extensao)) imagens.push(e.name);
    else if (EXTENSOES_COMPACTADAS.has(extensao)) compactados.push(e.name);
    if (!LEGIVEIS_NO_ZIP.has(extensao)) continue;
    if (parouNoLimite || tentativas >= MAX_ENTRADAS_LIDAS) {
      deFora++;
      continue;
    }
    tentativas++;
    let leitura: LeituraInterna;
    try {
      leitura = await lerInterno(e.name, await descompactar(e, ctx.orcamento), { nivel: 1, orcamento: ctx.orcamento });
    } catch (erro) {
      if (erro instanceof LimiteExcedido) {
        parouNoLimite = true;
        deFora++;
        continue;
      }
      leitura = semLeitura(erro instanceof ErroDeLeitura ? erro.motivo : MOTIVO.corrompido);
    }
    if (leitura.tipo === "pdf") pdfs.push(e.name);
    else if (leitura.tipo === "imagem") imagens.push(e.name);
    else if (leitura.tipo === "texto") {
      lidas++;
      blocos.push(`--- ${nomeLimpo(e.name)} ---\n${leitura.texto}`);
    } else blocos.push(`--- ${nomeLimpo(e.name)} ---\n[Não lido: ${leitura.motivo}]`);
  }

  const texto = [`Conteúdo do ZIP (${plural(entradas.length, "item", "itens")}):`, ...lista, ...blocos.flatMap((b) => ["", b])].join("\n");
  const frases: string[] = [];
  if (pdfs.length || imagens.length) {
    frases.push(
      `Há ${quantidades(pdfs.length, imagens.length)} dentro (${listaDeNomes([...pdfs, ...imagens], 5)}); ` +
        "PDF e imagem dentro do ZIP não são lidos: anexe-os soltos.",
    );
  }
  if (compactados.length) frases.push(`Compactado dentro do ZIP não é aberto (${listaDeNomes(compactados, 5)}); envie-o solto.`);
  if (deFora) {
    frases.push(
      parouNoLimite
        ? `A leitura parou no limite de 40 MB descompactados; ${plural(deFora, "arquivo ficou", "arquivos ficaram")} sem leitura.`
        : `O limite de ${MAX_ENTRADAS_LIDAS} arquivos lidos deixou ${plural(deFora, "arquivo", "arquivos")} de fora.`,
    );
  }
  if (ignoradas) frases.push(`${plural(ignoradas, "item com caminho inválido foi ignorado", "itens com caminho inválido foram ignorados")}.`);
  const base = `Arquivo ZIP com ${plural(entradas.length, "item", "itens")}, ${lidas ? plural(lidas, "lido", "lidos") : "nenhum lido"}`;
  return { tipo: "texto", texto, descricao: frases.length ? `${base}. ${frases.join(" ")}` : base };
}

/* ------------------------------------------------------------------------ */
/* Números para a descrição                                                   */
/* ------------------------------------------------------------------------ */

/** 182340 → "182.340". */
function milhar(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** "1 aba", "3 abas". */
function plural(n: number, um: string, varios: string): string {
  return `${milhar(n)} ${n === 1 ? um : varios}`;
}
