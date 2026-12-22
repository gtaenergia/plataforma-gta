import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { lerConteudo, type Leitura } from "@/lib/arquivos/leitura";
import { ProcessoIsolado } from "./apoio/isolado";

/*
 * Arquivo pequeno não esgota a memória nem o processador (revisão de segurança
 * de 22/12/2026). Cada arquivo é montado aqui e lido num processo separado, com
 * 384 MB de memória e, de tempo, no máximo 20 vezes o de um arquivo comum do
 * mesmo formato, medido na mesma hora. Sem as correções, estes arquivos levam
 * de minutos a dias, ou derrubam o processo.
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const VEZES_O_COMUM = 20;

const bytes = (s: string) => new TextEncoder().encode(s);
const repetir = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("");

async function zip(partes: Record<string, string>): Promise<Uint8Array> {
  const z = new JSZip();
  for (const [nome, conteudo] of Object.entries(partes)) z.file(nome, conteudo);
  return z.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const CELULA = '<row r="1"><c r="A1" t="str"><v>valor lido</v></c></row>';

function xlsx(p: { linhas?: string; antes?: string; depois?: string; nomes?: string; abas?: number; partes?: Record<string, string> }): Promise<Uint8Array> {
  const abas = p.abas ?? 1;
  const partes: Record<string, string> = {
    "xl/workbook.xml": `<workbook ${S}><sheets>${repetir(abas, (i) => `<sheet name="Aba ${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)}</sheets>${p.nomes ?? ""}</workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships>${repetir(abas, (i) => `<Relationship Id="rId${i + 1}" Type="http://x/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)}</Relationships>`,
    ...p.partes,
  };
  for (let i = 1; i <= abas; i++) {
    partes[`xl/worksheets/sheet${i}.xml`] = `<worksheet ${S}>${p.antes ?? ""}<sheetData>${p.linhas ?? CELULA}</sheetData>${p.depois ?? ""}</worksheet>`;
  }
  return zip(partes);
}

const docx = (corpo: string, partes: Record<string, string> = {}) => zip({ "word/document.xml": corpo, ...partes });
const ods = (corpo: string) => zip({ mimetype: "application/vnd.oasis.opendocument.spreadsheet", "content.xml": corpo });
const paragrafo = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;

type Formato = "xlsx" | "html" | "docx" | "ods" | "rtf";

/** Um arquivo comum de cada formato: o tempo dele é a medida dos demais. */
const COMUNS: Record<Formato, () => Promise<Uint8Array> | Uint8Array> = {
  xlsx: () => xlsx({ linhas: repetir(3000, (l) => `<row r="${l + 1}">${repetir(12, (c) => `<c r="${"ABCDEFGHIJKL"[c]}${l + 1}"><v>${l * c}</v></c>`)}</row>`) }),
  html: () => bytes(`<html><head><title>Memorial</title></head><body>${repetir(30_000, (i) => `<p class="x">Quadro <b>${i}</b> com <a href="#${i}">disjuntor</a></p>`)}</body></html>`),
  docx: () => docx(`<w:document>${repetir(40_000, (i) => paragrafo(`Item ${i} do memorial descritivo`))}</w:document>`),
  ods: () => ods(`<table:table table:name="A">${repetir(20_000, (i) => `<table:table-row><table:table-cell><text:p>Item ${i}</text:p></table:table-cell></table:table-row>`)}</table:table>`),
  rtf: () => bytes(`{\\rtf1 ${repetir(40_000, (i) => `Item ${i} do memorial\\par `)}}`),
};

interface Caso {
  nome: string;
  formato: Formato;
  arquivo: () => Promise<Uint8Array> | Uint8Array;
  /** O texto que a leitura ainda tem de trazer; ou o arquivo é recusado. */
  le?: string;
  recusa?: RegExp;
}

const CASOS: Caso[] = [
  { nome: "xlsx: mesclagem da planilha inteira", formato: "xlsx", arquivo: () => xlsx({ depois: '<mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>' }), le: "valor lido" },
  { nome: "xlsx: 900 milhões de colunas", formato: "xlsx", arquivo: () => xlsx({ antes: '<cols><col min="1" max="900000000" width="9"/></cols>' }), le: "valor lido" },
  { nome: "xlsx: nome definido sobre a planilha inteira", formato: "xlsx", arquivo: () => xlsx({ nomes: "<definedNames><definedName name=\"x\">'Aba 1'!$A$1:$XFD$1048576</definedName></definedNames>" }), le: "valor lido" },
  { nome: "xlsx: linha 4.294.967.294", formato: "xlsx", arquivo: () => xlsx({ linhas: '<row r="4294967294"><c r="A4294967294"><v>1</v></c></row>' }), recusa: /Não foi possível abrir/ },
  { nome: "xlsx: 600 abas com uma célula na última linha e coluna", formato: "xlsx", arquivo: () => xlsx({ abas: 600, linhas: `${CELULA}<row r="1048576"><c r="XFD1048576"><v>1</v></c></row>` }), le: "valor lido" },
  {
    nome: "xlsx: um texto de 1 MB em 100.000 células",
    formato: "xlsx",
    arquivo: () =>
      xlsx({
        linhas: repetir(2000, (l) => `<row r="${l + 1}">${'<c t="s"><v>0</v></c>'.replace("<c", `<c r="A${l + 1}"`)}${'<c t="s"><v>0</v></c>'.repeat(49)}</row>`),
        partes: { "xl/sharedStrings.xml": `<sst ${S}><si><t>valor lido ${"x".repeat(1_000_000)}</t></si></sst>` },
      }),
    le: "valor lido",
  },
  {
    nome: "xlsx: formato de número com 100.000 colchetes abertos",
    formato: "xlsx",
    arquivo: () =>
      xlsx({
        linhas: repetir(500, (l) => `<row r="${l + 1}"><c r="A${l + 1}" s="1"><v>1</v></c></row>`),
        partes: {
          "xl/styles.xml": `<styleSheet ${S}><numFmts count="1"><numFmt numFmtId="200" formatCode="${"[".repeat(100_000)}"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="200" applyNumberFormat="1"/></cellXfs></styleSheet>`,
        },
      }),
    recusa: /Não foi possível abrir/,
  },
  { nome: "html: 100.000 <title> sem fim", formato: "html", arquivo: () => bytes(`<html>valor lido${"<title>".repeat(100_000)}`), le: "valor lido" },
  { nome: "html: 100.000 <svg> sem fim", formato: "html", arquivo: () => bytes(`<html>valor lido${"<svg>".repeat(100_000)}`), le: "valor lido" },
  { nome: "html: 300.000 tags sem o sinal de fechar", formato: "html", arquivo: () => bytes(`<html>valor lido${"<br".repeat(300_000)}`), le: "valor lido" },
  { nome: "html: 300.000 espaços especiais seguidos", formato: "html", arquivo: () => bytes(`<html>valor lido${"\u2003".repeat(300_000)}fim`), le: "valor lido" },
  { nome: "rtf: 400.000 espaços seguidos", formato: "rtf", arquivo: () => bytes(`{\\rtf1 valor lido${" ".repeat(400_000)}fim}`), le: "valor lido" },
  { nome: "docx: 2 milhões de tags sem o sinal de fechar", formato: "docx", arquivo: () => docx(`${paragrafo("valor lido")}${"<a".repeat(2_000_000)}`), le: "valor lido" },
  { nome: "docx: atributos com aspas que não fecham", formato: "docx", arquivo: () => docx(`${paragrafo("valor lido")}${`<a "${"b".repeat(4_000)}"`.repeat(1_000)}`), le: "valor lido" },
  { nome: "docx: 300.000 comentários sem fim", formato: "docx", arquivo: () => docx(`${paragrafo("valor lido")}${"<!--".repeat(300_000)}`), le: "valor lido" },
  { nome: "docx: 300.000 trechos CDATA sem fim", formato: "docx", arquivo: () => docx(`${paragrafo("valor lido")}${"<![CDATA[".repeat(300_000)}`), le: "valor lido" },
  {
    nome: "docx: 400.000 espaços seguidos numa célula",
    formato: "docx",
    arquivo: () => docx(`<w:tbl><w:tr><w:tc>${paragrafo(`valor lido${" ".repeat(400_000)}fim`)}</w:tc></w:tr></w:tbl>`),
    le: "valor lido",
  },
  {
    nome: "docx: 20.000 tabelas uma dentro da outra",
    formato: "docx",
    arquivo: () => docx(`${"<w:tbl><w:tr><w:tc>".repeat(20_000)}${paragrafo(`valor lido ${"ab ".repeat(30_000)}`)}${"</w:tc></w:tr></w:tbl>".repeat(20_000)}`),
    le: "valor lido",
  },
  { nome: "docx: 200.000 relações sem o sinal de fechar", formato: "docx", arquivo: () => docx(paragrafo("valor lido"), { "_rels/.rels": "<Relationship ".repeat(200_000) }), le: "valor lido" },
  {
    nome: "ods: linha longa repetida em 20 abas",
    formato: "ods",
    arquivo: () =>
      ods(
        `<table:table><table:table-row table:number-rows-repeated="2000"><table:table-cell table:number-columns-repeated="50"><text:p>valor lido ${"x".repeat(5_000)}</text:p></table:table-cell></table:table-row></table:table>`.repeat(20),
      ),
    le: "valor lido",
  },
  { nome: "rtf dentro de zip: 10 milhões de grupos abertos", formato: "rtf", arquivo: () => zip({ "a.rtf": `{\\rtf1 ${"{".repeat(10_000_000)}`, "b.txt": "valor lido" }), le: "valor lido" },
];

describe("arquivo pequeno que esgotaria a memória ou o processador", () => {
  const processo = new ProcessoIsolado(384);
  const limites = new Map<Formato, number>();
  const ler = (nome: string, conteudo: Uint8Array, limite?: number) =>
    processo.chamar<Leitura>("lib/arquivos/leitura.ts", "lerConteudo", [nome, conteudo], limite);

  beforeAll(async () => {
    for (const [formato, comum] of Object.entries(COMUNS) as [Formato, () => Uint8Array][]) {
      const arquivo = await comum();
      let ms = 0;
      for (let i = 0; i < 2; i++) {
        const r = await ler(`comum.${formato}`, arquivo);
        if (r.tipo !== "ok" || r.valor.tipo !== "texto") throw new Error(`O arquivo comum .${formato} não foi lido: ${JSON.stringify(r).slice(0, 300)}`);
        ms = Math.max(ms, r.ms);
      }
      limites.set(formato, ms * VEZES_O_COMUM);
    }
  });
  afterAll(() => processo.encerrar());

  it.each(CASOS)("$nome", async (caso) => {
    const arquivo = await caso.arquivo();
    expect(arquivo.length, "o arquivo do teste é pequeno").toBeLessThan(1024 * 1024);
    const ehZip = arquivo[0] === 0x50 && caso.formato === "rtf";
    const r = await ler(`malicioso.${ehZip ? "zip" : caso.formato}`, arquivo, limites.get(caso.formato));
    if (r.tipo !== "ok") throw new Error(`A leitura não terminou: ${r.tipo}.`);
    if (caso.recusa) expect(r.valor).toMatchObject({ tipo: "sem_leitura", motivo: expect.stringMatching(caso.recusa) });
    else expect(r.valor).toMatchObject({ tipo: "texto", texto: expect.stringContaining(caso.le!) });
  });
});

describe("os limites não mudam a leitura de um arquivo comum", () => {
  it("xlsx: vale até a última linha do Excel; a seguinte é recusada", async () => {
    const naLinha = (n: number) => xlsx({ linhas: `<row r="${n}"><c r="A${n}" t="str"><v>fim</v></c></row>` });
    expect(await lerConteudo("a.xlsx", await naLinha(1_048_576))).toMatchObject({ tipo: "texto", texto: "Aba: Aba 1\nfim" });
    expect(await lerConteudo("a.xlsx", await naLinha(1_048_577))).toMatchObject({ tipo: "sem_leitura" });
  });
});
