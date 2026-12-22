import PizZip from "pizzip";
import type { ImageRun, Paragraph } from "docx";
import type { ChartRun } from "docx/charts";
import type { Figura, FiguraGrafico, FiguraImagem, ImagemLida, LerImagem } from "@/lib/proposta-ia/figuras";

/**
 * Fotos e gráficos dentro do .docx da proposta (servidor).
 *
 * O molde da proposta com IA traz, entre o investimento e as condições gerais,
 * um parágrafo só com `[[FIGURAS]]`, dentro de `{#temFiguras}…{/temFiguras}`:
 * sem figuras, o docxtemplater apaga o bloco e o documento sai igual ao dos
 * configuradores. Com figuras, o bloco fica e este passo troca o parágrafo pelas
 * figuras, na ordem, cada uma seguida da legenda "Figura N — …".
 *
 * O docxtemplater não sabe pôr imagem nem gráfico; o `patchDocument` do pacote
 * `docx` sabe, e acrescenta sozinho as partes que eles pedem (word/media,
 * word/charts, a planilha embutida do gráfico, as relações e os tipos). Os
 * delimitadores são `[[ ]]` justamente para não colidir com as tags `{ }` do
 * docxtemplater, que já foram consumidas quando este passo roda.
 *
 * O gráfico é NATIVO do Word (colunas agrupadas), não uma imagem: a pessoa pode
 * abrir "Editar dados" no Word, e a prévia na tela e o PDF o redesenham em SVG a
 * partir do próprio XML (`lib/documento/grafico-docx.ts`), como já fazem com o
 * gráfico do Solar.
 *
 * O pacote `docx` (~1 MB) só é carregado quando há figuras: este módulo entra no
 * registro de serviços, que quase toda rota importa.
 */

type Bibliotecas = typeof import("docx") & typeof import("docx/charts");

async function carregarBibliotecas(): Promise<Bibliotecas> {
  const [docx, graficos] = await Promise.all([import("docx"), import("docx/charts")]);
  return { ...docx, ...graficos };
}

/** O texto do parágrafo que o molde reserva para as figuras. */
export const MARCADOR_FIGURAS = "[[FIGURAS]]";

/**
 * Erro com mensagem pronta para a pessoa (imagem que não abre, molde sem o
 * lugar das figuras). Quem chama decide o status; o texto já explica o que houve.
 */
export class ErroDeFigura extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroDeFigura";
  }
}

/**
 * O motivo a acrescentar à mensagem: o que já foi escrito para a pessoa, ou
 * nada. A causa interna (biblioteca, disco, armazenamento) vai só para o log.
 */
function motivoParaAPessoa(causa: unknown): string {
  if (causa instanceof ErroDeFigura) return ` ${causa.message}`;
  console.error("Figura do documento: falha interna —", causa);
  return "";
}

/** 1 px (96 por polegada, a unidade do `docx`) = 15 twips (1440 por polegada). */
const TWIPS_POR_PX = 15;
const PX_POR_CM = 96 / 2.54;

/**
 * Largura útil da página do template-servicos (A4, margens de 1200 twips):
 * 11906 − 2 × 1200 = 9506 twips ≈ 16,8 cm. Só vale se o sectPr não puder ser lido.
 */
const LARGURA_UTIL_PADRAO_TWIPS = 9506;

/** Altura máxima de uma foto: mais que isso, uma foto em pé tomaria a página inteira. */
const ALTURA_MAXIMA_CM = 11;

/** Altura do gráfico em relação à largura (o Word insere em 6 × 3,5 pol., ~0,58). */
const PROPORCAO_GRAFICO = 0.55;

/**
 * Cores das séries: as da marca, as mesmas do molde (roxo dos títulos, laranja
 * das faixas, azul-marinho das tabelas, verde dos destaques). Sem elas, o Word
 * usaria as cores do tema do Office, que não são as da GTA.
 */
const CORES_DAS_SERIES = ["5B4FCF", "F26522", "1A2F4A", "1B7A3E"];

const COR_LEGENDA = "555555";

/**
 * Largura útil da página, em twips, lida do sectPr do corpo (o último do
 * document.xml): papel menos as margens e a medianiz.
 */
export function larguraUtilTwips(documentoXml: string): number {
  const inicio = documentoXml.lastIndexOf("<w:sectPr");
  if (inicio < 0) return LARGURA_UTIL_PADRAO_TWIPS;
  const sect = documentoXml.slice(inicio);
  const pgSz = sect.match(/<w:pgSz\b[^>]*>/)?.[0] ?? "";
  const pgMar = sect.match(/<w:pgMar\b[^>]*>/)?.[0] ?? "";
  const atributo = (tag: string, nome: string) => Number(tag.match(new RegExp(`\\bw:${nome}="(-?\\d+)"`))?.[1]);
  const papel = atributo(pgSz, "w");
  const esquerda = atributo(pgMar, "left");
  const direita = atributo(pgMar, "right");
  const medianiz = atributo(pgMar, "gutter") || 0;
  const util = papel - esquerda - direita - medianiz;
  return Number.isFinite(util) && util > 1000 ? util : LARGURA_UTIL_PADRAO_TWIPS;
}

/**
 * Largura e altura, em pixels, lidas do cabeçalho do próprio arquivo (PNG, JPEG
 * ou GIF). `null` quando o arquivo não é do formato que diz ser: é o que impede
 * uma imagem corrompida de virar um quadro de tamanho errado no documento.
 */
export function dimensoesDaImagem(bytes: Uint8Array, tipo: ImagemLida["tipo"]): { largura: number; altura: number } | null {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const valido = (largura: number, altura: number) => (largura > 0 && altura > 0 ? { largura, altura } : null);

  if (tipo === "png") {
    // Assinatura (8 bytes) e o primeiro bloco, IHDR: largura e altura em 32 bits.
    if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString("latin1", 12, 16) !== "IHDR") return null;
    return valido(b.readUInt32BE(16), b.readUInt32BE(20));
  }

  if (tipo === "gif") {
    if (b.length < 10 || b.toString("latin1", 0, 3) !== "GIF") return null;
    return valido(b.readUInt16LE(6), b.readUInt16LE(8));
  }

  // JPEG: percorre os segmentos até o SOF (início do quadro), que traz a medida.
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return null;
    const marcador = b[i + 1];
    if (marcador === 0xff) {
      i += 1; // byte de preenchimento
      continue;
    }
    // Marcadores sem comprimento: TEM e RST0…RST7.
    if (marcador === 0x01 || (marcador >= 0xd0 && marcador <= 0xd7)) {
      i += 2;
      continue;
    }
    if (marcador === 0xd9 || marcador === 0xda) return null; // fim ou dados antes de achar o SOF
    const comprimento = b.readUInt16BE(i + 2);
    // SOF0…SOF15, menos DHT (C4), JPG (C8) e DAC (CC), que não são quadros.
    const ehSof = marcador >= 0xc0 && marcador <= 0xcf && marcador !== 0xc4 && marcador !== 0xc8 && marcador !== 0xcc;
    if (ehSof) {
      if (i + 9 > b.length) return null;
      return valido(b.readUInt16BE(i + 7), b.readUInt16BE(i + 5));
    }
    i += 2 + comprimento;
  }
  return null;
}

/**
 * Tamanho da foto no papel, em pixels: a largura pedida (inteira ou metade da
 * útil), mantendo a proporção; se a altura passar do limite, é ela que manda.
 */
export function tamanhoDaImagem(
  dim: { largura: number; altura: number },
  larguraAlvoPx: number,
  alturaMaximaPx: number,
): { width: number; height: number } {
  let width = larguraAlvoPx;
  let height = (larguraAlvoPx * dim.altura) / dim.largura;
  if (height > alturaMaximaPx) {
    height = alturaMaximaPx;
    width = (alturaMaximaPx * dim.largura) / dim.altura;
  }
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

const nomeDaFigura = (n: number, f: Figura) => `“${f.legenda}” (figura ${n})`;

/** A legenda impressa embaixo de cada figura. */
function paragrafoDaLegenda(lib: Bibliotecas, n: number, legenda: string): Paragraph {
  const { AlignmentType, Paragraph, TextRun } = lib;
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    spacing: { before: 60, after: 240 },
    children: [new TextRun({ text: `Figura ${n} — ${legenda}`, italics: true, size: 20, color: COR_LEGENDA })],
  });
}

/** O parágrafo da figura fica preso à legenda: as duas nunca se separam numa quebra de página. */
const paragrafoDaFigura = (lib: Bibliotecas, filho: ImageRun | ChartRun) =>
  new lib.Paragraph({ alignment: lib.AlignmentType.CENTER, keepNext: true, spacing: { before: 160, after: 0 }, children: [filho] });

function imagemRun(lib: Bibliotecas, n: number, f: FiguraImagem, imagem: ImagemLida, larguraUtilPx: number): ImageRun {
  const dim = dimensoesDaImagem(imagem.bytes, imagem.tipo);
  if (!dim) {
    throw new ErroDeFigura(`A imagem da figura ${nomeDaFigura(n, f)} não pôde ser aberta: o arquivo não é um ${imagem.tipo.toUpperCase()} válido.`);
  }
  const alvo = f.largura === "metade" ? larguraUtilPx / 2 : larguraUtilPx;
  return new lib.ImageRun({
    type: imagem.tipo,
    data: imagem.bytes,
    transformation: tamanhoDaImagem(dim, alvo, ALTURA_MAXIMA_CM * PX_POR_CM),
    altText: { name: `Figura ${n}`, description: f.legenda, title: f.legenda },
  });
}

function graficoRun(lib: Bibliotecas, n: number, g: FiguraGrafico, larguraUtilPx: number): ChartRun {
  const valores = g.series.flatMap((s) => s.valores);
  try {
    return new lib.ChartRun({
      type: "column",
      stacking: "none",
      title: { text: g.titulo, font: { size: 12, bold: true, color: "1A2F4A" } },
      categories: g.categorias,
      series: g.series.map((s, i) => ({ name: s.nome, values: s.valores, color: CORES_DAS_SERIES[i % CORES_DAS_SERIES.length] })),
      // Uma série só já se explica pelo título; a legenda repetiria o nome dela.
      legend: g.series.length > 1 ? { position: "bottom" } : false,
      // O eixo começa no zero, como no redesenho em SVG: sem isso o Word começa
      // perto do menor valor e exagera a diferença entre as colunas.
      valueAxis: { ...(g.unidade ? { title: g.unidade } : {}), ...(valores.every((v) => v >= 0) ? { minimum: 0 } : {}) },
      transformation: { width: Math.round(larguraUtilPx), height: Math.round(larguraUtilPx * PROPORCAO_GRAFICO) },
      altText: { name: `Figura ${n}`, description: `Gráfico de colunas: ${g.titulo}. ${g.legenda}`, title: g.titulo },
    });
  } catch (e) {
    throw new ErroDeFigura(`O gráfico da figura ${nomeDaFigura(n, g)} não pôde ser montado.${motivoParaAPessoa(e)}`);
  }
}

/**
 * O `patchDocument` acrescenta "w15" ao mc:Ignorable de cada parte que reescreve,
 * mesmo quando ele já está lá. Prefixo repetido nessa lista é fora do padrão;
 * fica uma vez só.
 */
function semIgnoravelRepetido(xml: string): string {
  return xml.replace(/mc:Ignorable="([^"]*)"/g, (_, v: string) => `mc:Ignorable="${[...new Set(v.split(/\s+/).filter(Boolean))].join(" ")}"`);
}

/**
 * O Word dá o documento como corrompido quando dois desenhos têm o mesmo id
 * (wp:docPr). O `docx` numera os gráficos por um contador do processo, que pode
 * cair num id que o molde já usa (o logo da capa é o 1): os repetidos ganham um
 * id novo, acima de todos.
 */
function comIdsDeDesenhoUnicos(zip: PizZip): void {
  const partes = Object.keys(zip.files).filter((f) => /^word\/(header\d*|footer\d*|document)\.xml$/.test(f));
  // Cabeçalho e rodapé primeiro: são do molde e ficam como estão.
  partes.sort((a, b) => Number(a === "word/document.xml") - Number(b === "word/document.xml"));
  const todos = partes.flatMap((p) => [...zip.file(p)!.asText().matchAll(/<wp:docPr\b[^>]*?\bid="(\d+)"/g)].map((m) => Number(m[1])));
  let proximo = Math.max(0, ...todos) + 1;
  const vistos = new Set<number>();
  for (const parte of partes) {
    const xml = zip.file(parte)!.asText();
    const novo = xml.replace(/(<wp:docPr\b[^>]*?\bid=")(\d+)(")/g, (_, antes: string, id: string, depois: string) => {
      const n = Number(id);
      if (!vistos.has(n)) {
        vistos.add(n);
        return `${antes}${id}${depois}`;
      }
      vistos.add(proximo);
      return `${antes}${proximo++}${depois}`;
    });
    if (novo !== xml) zip.file(parte, novo);
  }
}

/**
 * Troca o parágrafo `[[FIGURAS]]` do .docx já preenchido pelas figuras, na
 * ordem. Sem figuras, devolve o mesmo buffer, intacto.
 *
 * As imagens são lidas por `lerImagem` (o armazenamento da conversa); se uma
 * falhar, a geração para com um `ErroDeFigura` que diz qual figura foi — uma
 * proposta não sai com uma foto faltando em silêncio.
 */
export async function aplicarFiguras(docx: Buffer, figuras: Figura[], lerImagem: LerImagem): Promise<Buffer> {
  if (!figuras.length) return docx;

  const documento = new PizZip(docx).file("word/document.xml")?.asText() ?? "";
  const ocorrencias = documento.split(MARCADOR_FIGURAS).length - 1;
  if (ocorrencias === 0) {
    throw new ErroDeFigura("O modelo deste documento não tem lugar para figuras. As fotos e os gráficos não puderam ser incluídos.");
  }
  if (ocorrencias > 1) {
    throw new ErroDeFigura(`O texto da proposta contém a marcação reservada “${MARCADOR_FIGURAS}”. Remova-a do texto e gere o documento de novo.`);
  }
  const larguraUtilPx = larguraUtilTwips(documento) / TWIPS_POR_PX;

  // Todas as imagens são lidas antes de montar qualquer coisa: se uma faltar, nada é feito pela metade.
  const imagens = await Promise.all(
    figuras.map(async (f, i) => {
      if (f.tipo !== "imagem") return null;
      try {
        return await lerImagem(f.anexoId);
      } catch (e) {
        throw new ErroDeFigura(`Não foi possível ler a imagem da figura ${nomeDaFigura(i + 1, f)}.${motivoParaAPessoa(e)}`);
      }
    }),
  );

  const lib = await carregarBibliotecas();
  const paragrafos: Paragraph[] = [];
  figuras.forEach((f, i) => {
    const n = i + 1;
    const filho = f.tipo === "imagem" ? imagemRun(lib, n, f, imagens[i]!, larguraUtilPx) : graficoRun(lib, n, f, larguraUtilPx);
    paragrafos.push(paragrafoDaFigura(lib, filho), paragrafoDaLegenda(lib, n, f.legenda));
  });

  const remendado = await lib.patchDocument({
    outputType: "nodebuffer",
    data: docx,
    placeholderDelimiters: { start: "[[", end: "]]" },
    keepOriginalStyles: false,
    patches: { FIGURAS: { type: lib.PatchType.DOCUMENT, children: paragrafos } },
  });

  const zip = new PizZip(remendado);
  for (const nome of Object.keys(zip.files)) {
    if (!/^word\/.*\.xml$/.test(nome) || zip.files[nome].dir) continue;
    const xml = zip.file(nome)!.asText();
    if (!xml.includes("mc:Ignorable=")) continue;
    const limpo = semIgnoravelRepetido(xml);
    if (limpo !== xml) zip.file(nome, limpo);
  }
  comIdsDeDesenhoUnicos(zip);
  if (zip.file("word/document.xml")!.asText().includes(MARCADOR_FIGURAS)) {
    throw new ErroDeFigura("As figuras não puderam ser colocadas no documento. Tente gerar de novo.");
  }
  return zip.generate({ type: "nodebuffer", compression: "DEFLATE" }) as Buffer;
}
