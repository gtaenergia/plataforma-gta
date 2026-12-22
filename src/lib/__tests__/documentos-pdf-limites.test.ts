import zlib from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { abrirPdf } from "@/lib/documentos/abrir-pdf";
import { ProcessoIsolado } from "./apoio/isolado";

/*
 * Contar e separar as páginas de um PDF pequeno não esgota a memória nem o
 * processador (revisão de segurança de 22/12/2026). Como em
 * `arquivos-limites.test.ts`: processo separado e, de tempo, no máximo 20 vezes
 * o de um PDF comum, medido na mesma hora. O PDF que passa dos limites não é
 * recusado: fica sem a conta das páginas, e a leitura segue com ele inteiro.
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const VEZES_O_COMUM = 20;
/** O que abrir um PDF pequeno pode somar à memória do processo. */
const MEMORIA_MB = 150;

const latin1 = (s: string) => Buffer.from(s, "latin1");

/** Um PDF montado à mão: os objetos na ordem dada, sem tabela de referências (o pdf-lib não precisa dela). */
const pdf = (objetos: (string | Buffer)[], trailer = "/Root 1 0 R") =>
  new Uint8Array(Buffer.concat([latin1("%PDF-1.7\n"), ...objetos.map((o) => (typeof o === "string" ? latin1(o) : o)), latin1(`\ntrailer\n<< ${trailer} >>\n%%EOF\n`)]));
const objeto = (n: number, corpo: string) => `${n} 0 obj\n${corpo}\nendobj\n`;
const fluxo = (n: number, dicionario: string, conteudo: Buffer) =>
  Buffer.concat([latin1(`${n} 0 obj\n<< ${dicionario} /Length ${conteudo.length} >>\nstream\n`), conteudo, latin1("\nendstream\nendobj\n")]);
const compactado = (s: string | Buffer) => zlib.deflateSync(typeof s === "string" ? latin1(s) : s, { level: 9 });

/** 200 MB de espaços em 200 KB, montados uma vez. */
let guardado: Buffer | undefined;
const duzentosMb = () => (guardado ??= compactado(Buffer.alloc(200 * 1024 * 1024, " ")));

const UMA_PAGINA = [
  objeto(1, "<< /Type /Catalog /Pages 2 0 R >>"),
  objeto(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
  objeto(3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>"),
];

/** Objetos dentro de um fluxo compactado, como os programas atuais gravam. */
function fluxoDeObjetos(n: number, objetos: [numero: number, corpo: string][]): Buffer {
  let posicao = 0;
  const indice = objetos.map(([numero, corpo]) => {
    const item = `${numero} ${posicao}`;
    posicao += corpo.length + 1;
    return item;
  });
  const cabeca = `${indice.join(" ")} `;
  return fluxo(n, `/Type /ObjStm /N ${objetos.length} /First ${cabeca.length} /Filter /FlateDecode`, compactado(cabeca + objetos.map(([, c]) => `${c} `).join("")));
}

const CASOS: { nome: string; arquivo: () => Uint8Array }[] = [
  {
    nome: "fluxo de objetos de 200 MB em 200 KB",
    arquivo: () => pdf([...UMA_PAGINA, fluxo(9, "/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode", duzentosMb())]),
  },
  {
    nome: "o mesmo fluxo compactado duas vezes",
    arquivo: () => pdf([...UMA_PAGINA, fluxo(9, "/Type /ObjStm /N 1 /First 4 /Filter [/FlateDecode /FlateDecode]", compactado(duzentosMb()))]),
  },
  {
    nome: "trinta fluxos de 15 MB",
    arquivo: () => {
      const conteudo = compactado(Buffer.alloc(15 * 1024 * 1024, " "));
      return pdf([...UMA_PAGINA, ...Array.from({ length: 30 }, (_, i) => fluxo(9 + i, "/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode", conteudo))]);
    },
  },
  {
    nome: "tabela de referências que declara 2 bilhões de itens",
    arquivo: () => pdf([...UMA_PAGINA, fluxo(9, "/Type /XRef /Size 2000000000 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode", compactado("\0\0\0\0"))]),
  },
  {
    nome: "árvore de páginas em que cada ramo aparece duas vezes, 40 níveis",
    arquivo: () =>
      pdf([
        objeto(1, "<< /Type /Catalog /Pages 10 0 R >>"),
        ...Array.from({ length: 40 }, (_, i) => objeto(10 + i, `<< /Type /Pages /Kids [${11 + i} 0 R ${11 + i} 0 R] /Count 1 >>`)),
        objeto(50, "<< /Type /Page /Parent 49 0 R /MediaBox [0 0 100 100] >>"),
      ]),
  },
  {
    nome: "100.000 objetos sobre o mesmo trecho",
    arquivo: () => {
      const cabeca = Array.from({ length: 100_000 }, (_, i) => `${100 + i} 0`).join(" ") + " ";
      return pdf([...UMA_PAGINA, fluxo(9, `/Type /ObjStm /N 100000 /First ${cabeca.length} /Filter /FlateDecode`, compactado(`${cabeca}(${"x".repeat(500_000)})`))]);
    },
  },
  { nome: "300.000 algarismos soltos entre os objetos", arquivo: () => pdf([...UMA_PAGINA, "x ", "1".repeat(300_000), "\n"]) },
];

describe("PDF pequeno que esgotaria a memória ou o processador", () => {
  const processo = new ProcessoIsolado(384);
  let limite = 0;
  const abrir = (arquivo: Uint8Array, limiteMs?: number) => processo.chamar<number | null>("lib/documentos/abrir-pdf.ts", "abrirPdf", [arquivo], limiteMs, "paginas");

  beforeAll(async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 400; i++) doc.addPage([300, 300]).drawText(`Página ${i + 1}`);
    const comum = await doc.save();
    for (let i = 0; i < 2; i++) {
      const r = await abrir(comum);
      if (r.tipo !== "ok" || r.valor !== 400) throw new Error(`O PDF comum não foi aberto: ${JSON.stringify(r)}`);
      limite = Math.max(limite, r.ms * VEZES_O_COMUM);
    }
  });
  afterAll(() => processo.encerrar());

  it.each(CASOS)("$nome", async (caso) => {
    const arquivo = caso.arquivo();
    expect(arquivo.length, "o arquivo do teste é pequeno").toBeLessThan(1024 * 1024);
    const r = await abrir(arquivo, limite);
    if (r.tipo !== "ok") throw new Error(`A abertura não terminou: ${r.tipo}.`);
    expect(r.memoriaMb, "memória somada ao processo, em MB").toBeLessThan(MEMORIA_MB);
    expect([1, null]).toContain(r.valor);
  });
});

describe("os limites não mudam a abertura de um PDF comum", () => {
  it("com fluxo de objetos: conta e separa as páginas", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 7; i++) doc.addPage([200 + i, 300]);
    const r = await abrirPdf(await doc.save({ useObjectStreams: true }));
    expect(r.paginas).toBe(7);
    expect(r.pdf!.getPages().map((p) => p.getWidth())).toEqual([200, 201, 202, 203, 204, 205, 206]);
  });

  it("com 60.000 marcas de estrutura (3 MB de objetos): conta as páginas", async () => {
    const marcas = Array.from({ length: 300 }, (_, f) =>
      fluxoDeObjetos(
        10 + f,
        Array.from({ length: 200 }, (_, i): [number, string] => [1000 + f * 200 + i, `<</Type/StructElem/S/P/P 3 0 R/Pg 3 0 R/K[${i}]>>`]),
      ),
    );
    expect((await abrirPdf(pdf([...UMA_PAGINA, ...marcas]))).paginas).toBe(1);
  });

  it("objetos no fluxo fora da ordem e um deles numérico", async () => {
    const r = await abrirPdf(
      pdf([
        fluxoDeObjetos(9, [
          [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 4 0 R 100] >>"],
          [4, "250"],
          [1, "<< /Type /Catalog /Pages 2 0 R >>"],
          [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
        ]),
      ]),
    );
    expect(r.paginas).toBe(1);
    expect(r.pdf!.getPage(0).getWidth()).toBe(250);
  });

  it("protegido por senha: conta as páginas, sem separar", async () => {
    const r = await abrirPdf(pdf([...UMA_PAGINA, objeto(8, "<< /Filter /Standard /V 1 >>")], "/Root 1 0 R /Encrypt 8 0 R"));
    expect(r).toEqual({ pdf: null, paginas: 1 });
  });

  it("o que não é PDF fica sem a conta", async () => {
    expect(await abrirPdf(latin1("isto não é um PDF"))).toEqual({ pdf: null, paginas: null });
  });
});
