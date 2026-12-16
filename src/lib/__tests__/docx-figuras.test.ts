import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import PizZip from "pizzip";
import { renderDocx } from "@/lib/docx/generate";
import { aplicarFiguras, dimensoesDaImagem, ErroDeFigura, larguraUtilTwips, MARCADOR_FIGURAS, tamanhoDaImagem } from "@/lib/docx/figuras";
import { lerGraficoDeColunas, svgDoGrafico } from "@/lib/documento/grafico-docx";
import type { Figura, ImagemLida, LerImagem } from "@/lib/proposta-ia/figuras";
import { SERVICO_IA } from "@/lib/propostas/types";
import { getService } from "@/services/registry";
import { TEMPLATE_SERVICOS } from "@/services/_cpq/proposta";
import { TEMPLATE_PROPOSTA_IA } from "@/services/proposta-ia";

/**
 * Fotos e gráficos dentro do .docx da proposta com IA.
 *
 * O molde da proposta com IA é uma cópia do template-servicos com um bloco a
 * mais ({#temFiguras} / [[FIGURAS]] / {/temFiguras}). Duas garantias aqui:
 * - sem figuras, o documento sai IGUAL ao dos configuradores (a cópia não
 *   estragou nada e o bloco some sem deixar rastro);
 * - com figuras, o .docx leva a foto e um gráfico nativo de colunas agrupadas
 *   que o redesenho em SVG da prévia e do PDF consegue ler, cada um com a
 *   legenda "Figura N — …".
 */

vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => ({ id: "u-teste", email: "teste@exemplo.com", name: "Pessoa de Teste", role: "member" }),
  getSessionUser: async () => null,
  requirePageUser: async () => null,
}));

const ler = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel));
const servico = getService(SERVICO_IA)!;

/** O formData que o /api/gerar recebe da proposta com IA (o de `montarFormData`). */
const FORM = {
  clienteNome: "Condomínio Jardim das Flores",
  cidadeUf: "Goiânia/GO",
  localAtividade: "Torres A e B",
  referenciaSeq: 3,
  dataEmissao: "2026-12-15",
  validadeDias: 20,
  formaPagamento: "50% na contratação e 50% na entrega do relatório",
  engenheiroResponsavel: "Ana Beatriz Lima",
  prefixoReferencia: "TERMO",
  titulo: "PROPOSTA TÉCNICA E COMERCIAL — INSPEÇÃO TERMOGRÁFICA",
  objeto: "Inspeção termográfica dos quadros elétricos das Torres A e B.",
  prazoExecucao: "10 dias após a vistoria",
  itens: [
    { descricao: "Inspeção termográfica com relatório técnico", valor: "4.800,00", condicao: "50% na contratação" },
    { descricao: "Visita técnica prévia", valor: "0" },
  ],
  observacoes: ["Serviços conforme normas técnicas vigentes."],
};

const ID_FOTO = "3f1c2b9a-4d5e-4f60-8a7b-9c0d1e2f3a4b";

const FIGURAS: Figura[] = [
  { id: "f1", tipo: "imagem", anexoId: ID_FOTO, legenda: "Quadro geral da Torre A", largura: "inteira" },
  {
    id: "f2",
    tipo: "grafico",
    titulo: "Consumo mensal",
    legenda: "Consumo dos últimos três meses",
    categorias: ["Out", "Nov", "Dez"],
    series: [
      { nome: "2025", valores: [820, 790, 860] },
      { nome: "2026", valores: [760, 740, 800] },
    ],
    unidade: "kWh",
  },
];

/** CRC-32 dos blocos do PNG (o mesmo do zlib). */
function crc32(dados: Buffer): number {
  let c = 0xffffffff;
  for (const byte of dados) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Um PNG válido de `largura` × `altura` pixels, RGB, todo preto. */
function png(largura: number, altura: number): Buffer {
  const bloco = (tipo: string, dados: Buffer) => {
    const tamanho = Buffer.alloc(4);
    tamanho.writeUInt32BE(dados.length);
    const corpo = Buffer.concat([Buffer.from(tipo, "latin1"), dados]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(corpo));
    return Buffer.concat([tamanho, corpo, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0);
  ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8; // bits por canal
  ihdr[9] = 2; // RGB
  const linhas = Buffer.alloc((largura * 3 + 1) * altura); // filtro 0 + pixels pretos
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    bloco("IHDR", ihdr),
    bloco("IDAT", zlib.deflateSync(linhas)),
    bloco("IEND", Buffer.alloc(0)),
  ]);
}

/** As tags `{...}` de um molde (runs emendados), sem fechamentos. */
function tagsDoMolde(molde: Buffer): string[] {
  const zip = new PizZip(molde);
  const texto = Object.keys(zip.files)
    .filter((f) => /^word\/(document|header\d*|footer\d*)\.xml$/.test(f))
    .map((f) => zip.files[f].asText())
    .join("\n")
    .replace(/<[^>]+>/g, "");
  return [...texto.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1].trim());
}

/** O texto impresso do corpo, um parágrafo por linha. */
function textoDo(docx: Buffer): string {
  return new PizZip(docx)
    .file("word/document.xml")!
    .asText()
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "");
}

/** Os arquivos de word/media (os dois logos do molde, mais as fotos). */
const midiasDo = (docx: Buffer) => {
  const zip = new PizZip(docx);
  return Object.keys(zip.files).filter((n) => /^word\/media\/[^/]+$/.test(n) && !zip.files[n].dir);
};

/** Largura e altura, em cm, de cada desenho das figuras (o docPr delas se chama "Figura N"). */
const medidasDasFiguras = (xml: string) =>
  [...xml.matchAll(/<w:drawing>[\s\S]*?<\/w:drawing>/g)]
    .map((m) => m[0])
    .filter((d) => /<wp:docPr\b[^>]*\bname="Figura \d+"/.test(d))
    .map((d) => {
      const [, cx, cy] = d.match(/<wp:extent cx="(\d+)" cy="(\d+)"/)!;
      return { largura: Number(cx) / 360000, altura: Number(cy) / 360000, grafico: d.includes("<c:chart") };
    });

/** O .docx da proposta como as rotas montam: schema → mapper → molde → figuras. */
async function montar(figuras: Figura[], lerImagem?: LerImagem): Promise<Buffer> {
  const valido = servico.zodSchema.parse({ ...FORM, figuras });
  const { data, patch } = servico.map(valido);
  const docx = renderDocx(ler(servico.templateFile), data as Record<string, unknown>, patch);
  return servico.posProcessar!(docx, valido, { lerImagem });
}

describe("molde da proposta com IA sem figuras", () => {
  it("é o template-servicos com o bloco das figuras, e nada mais muda", () => {
    expect(servico.templateFile).toBe(TEMPLATE_PROPOSTA_IA);
    const velho = new PizZip(ler(TEMPLATE_SERVICOS));
    const novo = new PizZip(ler(TEMPLATE_PROPOSTA_IA));
    expect(Object.keys(novo.files)).toEqual(Object.keys(velho.files));
    // Estilos, numeração, cabeçalho, rodapé, logos: byte a byte iguais.
    for (const nome of Object.keys(velho.files).filter((n) => !velho.files[n].dir && n !== "word/document.xml")) {
      expect(Buffer.from(novo.file(nome)!.asUint8Array()).equals(Buffer.from(velho.file(nome)!.asUint8Array())), nome).toBe(true);
    }
    // As mesmas tags, mais a abertura e o fechamento do bloco.
    const tagsNovo = tagsDoMolde(ler(TEMPLATE_PROPOSTA_IA));
    expect(tagsNovo.filter((t) => !/^[#/]temFiguras$/.test(t))).toEqual(tagsDoMolde(ler(TEMPLATE_SERVICOS)));
    expect(tagsNovo.filter((t) => /temFiguras/.test(t))).toEqual(["#temFiguras", "/temFiguras"]);
    // O marcador fica num parágrafo próprio, num run só: é assim que o patch o acha.
    expect(novo.file("word/document.xml")!.asText()).toMatch(/<w:p><w:pPr><w:jc w:val="center"\/><\/w:pPr><w:r><w:t>\[\[FIGURAS\]\]<\/w:t><\/w:r><\/w:p>/);
  });

  it("nenhuma tag do molde novo fica sem valor no mapper da proposta com IA", () => {
    // O par do teste de docx-render (que só percorre SERVICES): tag sem chave vira um buraco em branco no papel.
    const { data } = servico.map(servico.zodSchema.parse(FORM));
    const d = data as Record<string, unknown>;
    const conhecidas = new Set(Object.keys(d));
    for (const v of Object.values(d)) {
      if (Array.isArray(v)) v.forEach((item) => item && typeof item === "object" && Object.keys(item).forEach((k) => conhecidas.add(k)));
    }
    const tags = tagsDoMolde(ler(TEMPLATE_PROPOSTA_IA)).filter((t) => !t.startsWith("/")).map((t) => t.replace(/^[#^]/, ""));
    expect([...new Set(tags)].filter((t) => !conhecidas.has(t))).toEqual([]);
  });

  it("o bloco fica entre o investimento e as condições gerais", () => {
    const texto = textoDo(ler(TEMPLATE_PROPOSTA_IA));
    const pos = (s: string) => texto.indexOf(s);
    expect(pos("{valorTotalExtenso}")).toBeLessThan(pos("{#temFiguras}"));
    expect(pos("{#temFiguras}")).toBeLessThan(pos(MARCADOR_FIGURAS));
    expect(pos(MARCADOR_FIGURAS)).toBeLessThan(pos("{/temFiguras}"));
    expect(pos("{/temFiguras}")).toBeLessThan(pos("CONDIÇÕES GERAIS"));
  });

  it("sai com o mesmo texto do template-servicos, sem marcador nem tag sobrando", async () => {
    const valido = servico.zodSchema.parse(FORM);
    const { data } = servico.map(valido);
    expect((data as Record<string, unknown>).temFiguras).toBe(false);
    const comMoldeNovo = await montar([]);
    const comMoldeVelho = renderDocx(ler(TEMPLATE_SERVICOS), data as Record<string, unknown>);
    expect(textoDo(comMoldeNovo)).toBe(textoDo(comMoldeVelho));
    const xml = new PizZip(comMoldeNovo).file("word/document.xml")!.asText();
    expect(xml).not.toContain(MARCADOR_FIGURAS);
    expect(xml).not.toContain("temFiguras");
    expect(xml).not.toContain("<c:chart");
    expect(midiasDo(comMoldeNovo)).toHaveLength(2);
  });

  it("aplicarFiguras sem figuras devolve o mesmo buffer, sem ler nada", async () => {
    const docx = renderDocx(ler(TEMPLATE_PROPOSTA_IA), { temFiguras: true });
    const lerImagem = vi.fn();
    expect(await aplicarFiguras(docx, [], lerImagem)).toBe(docx);
    expect(lerImagem).not.toHaveBeenCalled();
  });
});

describe("molde da proposta com IA com uma foto e um gráfico", () => {
  const foto: ImagemLida = { bytes: png(2, 1), tipo: "png" };

  it("põe a foto, o gráfico nativo e as legendas no lugar do marcador", async () => {
    const lidas: string[] = [];
    const docx = await montar(FIGURAS, async (id) => {
      lidas.push(id);
      return foto;
    });
    expect(lidas).toEqual([ID_FOTO]);
    const zip = new PizZip(docx);
    const xml = zip.file("word/document.xml")!.asText();

    expect(xml).not.toContain(MARCADOR_FIGURAS);
    expect(xml).not.toContain("temFiguras");
    expect(xml).toContain("<pic:pic");
    expect(xml).toMatch(/<c:chart\b[^>]*r:id="[^"]+"/);
    const texto = textoDo(docx);
    expect(texto).toContain("Figura 1 — Quadro geral da Torre A");
    expect(texto).toContain("Figura 2 — Consumo dos últimos três meses");
    // Na ordem: a foto, a legenda dela, o gráfico, a legenda dele — antes das condições gerais.
    const ordem = [xml.indexOf("<pic:pic"), xml.indexOf("Figura 1 — "), xml.indexOf("<c:chart"), xml.indexOf("Figura 2 — "), xml.indexOf("CONDIÇÕES GERAIS")];
    expect([...ordem].sort((a, b) => a - b)).toEqual(ordem);
    // O resto do documento segue lá.
    expect(texto).toContain("Ana Beatriz Lima");
    expect(texto).toContain("R$ 4.800,00");

    // A foto entra como arquivo próprio, além dos dois logos do molde.
    const midias = midiasDo(docx);
    expect(midias).toHaveLength(3);
    expect(midias.some((n) => Buffer.from(zip.file(n)!.asUint8Array()).equals(foto.bytes))).toBe(true);

    // Largura útil inteira (≈ 16,8 cm), proporção 2:1 mantida; o gráfico também na largura útil.
    const [daFoto, doGrafico] = medidasDasFiguras(xml);
    expect(daFoto.grafico).toBe(false);
    expect(daFoto.largura).toBeCloseTo(16.77, 1);
    expect(daFoto.largura / daFoto.altura).toBeCloseTo(2, 1);
    expect(doGrafico.grafico).toBe(true);
    expect(doGrafico.largura).toBeCloseTo(16.77, 1);

    // O gráfico é uma parte do pacote, com tipo declarado e relação no documento.
    const graficos = Object.keys(zip.files).filter((n) => /^word\/charts\/chart\d+\.xml$/.test(n));
    expect(graficos).toHaveLength(1);
    const tipos = zip.file("[Content_Types].xml")!.asText();
    expect(tipos).toMatch(/Extension="png"/);
    expect(tipos).toContain(`PartName="/${graficos[0]}"`);
    expect(tipos).toContain("application/vnd.openxmlformats-officedocument.drawingml.chart+xml");
    const rels = zip.file("word/_rels/document.xml.rels")!.asText();
    expect(rels).toContain(`Target="${graficos[0].replace("word/", "")}"`);

    // Nenhum id de desenho repetido (o Word dá o arquivo como corrompido) e nenhum prefixo repetido no mc:Ignorable.
    const ids = ["word/document.xml", "word/header1.xml"].flatMap((p) => [...zip.file(p)!.asText().matchAll(/<wp:docPr\b[^>]*?\bid="(\d+)"/g)].map((m) => m[1]));
    expect(new Set(ids).size).toBe(ids.length);
    for (const nome of Object.keys(zip.files).filter((n) => n.endsWith(".xml"))) {
      const ignoraveis = zip.file(nome)!.asText().match(/mc:Ignorable="([^"]*)"/)?.[1].split(/\s+/) ?? [];
      expect(new Set(ignoraveis).size, nome).toBe(ignoraveis.length);
    }
  });

  it("o gráfico é de colunas agrupadas e o redesenho em SVG o lê inteiro", async () => {
    const zip = new PizZip(await montar(FIGURAS, async () => foto));
    const nome = Object.keys(zip.files).find((n) => /^word\/charts\/chart\d+\.xml$/.test(n))!;
    const grafico = zip.file(nome)!.asText();
    expect(grafico).toContain("<c:barChart>");
    expect(grafico).toContain('<c:barDir val="col"/>');
    expect(grafico).toContain('<c:grouping val="clustered"/>');
    expect(grafico).toMatch(/<c:pt idx="0"><c:v>Out<\/c:v><\/c:pt>/);

    const tema = zip.file("word/theme/theme1.xml")!.asText();
    const g = lerGraficoDeColunas(grafico, tema)!;
    expect(g).not.toBeNull();
    expect(g.categorias).toEqual(["Out", "Nov", "Dez"]);
    expect(g.series.map((s) => s.nome)).toEqual(["2025", "2026"]);
    expect(g.series.map((s) => s.valores)).toEqual([[820, 790, 860], [760, 740, 800]]);
    // As cores da marca (roxo e laranja do molde), não as do tema do Office.
    expect(g.series.map((s) => s.cor)).toEqual(["#5B4FCF", "#F26522"]);
    expect(g.tituloEixoValores).toBe("kWh");
    // O título do gráfico, com a fonte que o .docx guarda (12 pt, negrito, azul-marinho do molde).
    expect(g.titulo).toEqual({ texto: "Consumo mensal", tamanho: 12, negrito: true, cor: "#1A2F4A" });
    expect(g.legenda).toBe(true);

    const svg = svgDoGrafico(g, 475, 260);
    expect(svg).toContain(">Consumo mensal<");
    expect(svg).toContain(">kWh<");
    // 6 colunas + 2 quadradinhos da legenda + o fundo.
    expect(svg.match(/<rect /g)).toHaveLength(6 + 2 + 1);
  });

  it("o gráfico do Solar (título apagado no Word) segue sem título no redesenho", () => {
    const zip = new PizZip(ler("src/services/solar/template.docx"));
    const g = lerGraficoDeColunas(zip.file("word/charts/chart1.xml")!.asText(), zip.file("word/theme/theme1.xml")!.asText())!;
    expect(g.titulo).toBeNull();
  });

  it("uma série só: sem legenda (o título já diz), e o eixo começa no zero", async () => {
    const umaSerie: Figura = { ...(FIGURAS[1] as Extract<Figura, { tipo: "grafico" }>), series: [{ nome: "Consumo", valores: [820, 790, 860] }] };
    const zip = new PizZip(await montar([umaSerie]));
    const grafico = zip.file(Object.keys(zip.files).find((n) => /^word\/charts\/chart\d+\.xml$/.test(n))!)!.asText();
    expect(grafico).not.toContain("<c:legend>");
    expect(grafico).toMatch(/<c:valAx>[\s\S]*?<c:min val="0"\/>/);
  });

  it("foto pela metade da largura, e foto em pé limitada a 11 cm de altura", async () => {
    const metade: Figura = { ...(FIGURAS[0] as Extract<Figura, { tipo: "imagem" }>), largura: "metade" };
    const emPe: Figura = { ...(FIGURAS[0] as Extract<Figura, { tipo: "imagem" }>), id: "f3", legenda: "Painel em pé" };
    const fila: ImagemLida[] = [foto, { bytes: png(1, 3), tipo: "png" }];
    const docx = await montar([metade, emPe], async () => fila.shift()!);
    const xml = new PizZip(docx).file("word/document.xml")!.asText();
    const medidas = medidasDasFiguras(xml);
    expect(medidas).toHaveLength(2);
    expect(medidas[0].largura).toBeCloseTo(16.77 / 2, 1);
    expect(medidas[1].altura).toBeCloseTo(11, 1);
    expect(medidas[1].largura).toBeCloseTo(11 / 3, 1);
    expect(textoDo(docx)).toContain("Figura 2 — Painel em pé");
  });
});

describe("erros das figuras", () => {
  it("imagem que não se lê para a geração com mensagem que diz qual figura foi", async () => {
    const falha = montar(FIGURAS, async () => {
      throw new Error("A imagem da figura não pertence a esta proposta.");
    });
    await expect(falha).rejects.toBeInstanceOf(ErroDeFigura);
    await expect(montar(FIGURAS, async () => Promise.reject(new Error("x")))).rejects.toThrow(/Quadro geral da Torre A/);
  });

  it("arquivo que não é o formato que diz ser não vira figura", async () => {
    await expect(montar(FIGURAS, async () => ({ bytes: Buffer.from("não é png"), tipo: "png" }))).rejects.toThrow(/não é um PNG válido/);
  });

  it("foto sem proposta salva (sem quem leia a imagem) não monta; gráfico sozinho monta", async () => {
    await expect(montar(FIGURAS)).rejects.toThrow(/proposta salva/);
    await expect(montar([FIGURAS[1]])).resolves.toBeInstanceOf(Buffer);
  });

  it("documento sem o marcador não engole as figuras em silêncio", async () => {
    const semMarcador = renderDocx(ler(TEMPLATE_SERVICOS), {});
    await expect(aplicarFiguras(semMarcador, FIGURAS, async () => ({ bytes: png(2, 1), tipo: "png" }))).rejects.toThrow(/não tem lugar para figuras/);
  });

  it("/api/gerar: figuras sem propostaId respondem 400", async () => {
    const { POST } = await import("@/app/api/gerar/route");
    const res = await POST(
      new Request("http://localhost/api/gerar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ serviceKey: SERVICO_IA, formData: { ...FORM, figuras: FIGURAS } }),
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/proposta salva/);
    // Carregar a rota (e tudo o que ela importa) passa dos 5 s quando a suíte roda junto com as outras.
  }, 60_000);
});

describe("medidas das imagens", () => {
  it("lê largura e altura do cabeçalho de PNG, GIF e JPEG", () => {
    expect(dimensoesDaImagem(png(2, 1), "png")).toEqual({ largura: 2, altura: 1 });
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xc8, 0x00, 0, 0, 0]);
    expect(dimensoesDaImagem(gif, "gif")).toEqual({ largura: 320, altura: 200 });
    // SOI, um APP0 qualquer e o SOF0 com altura 480 e largura 640.
    const jpeg = Buffer.from([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
      0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    expect(dimensoesDaImagem(jpeg, "jpg")).toEqual({ largura: 640, altura: 480 });
    expect(dimensoesDaImagem(Buffer.from("qualquer coisa"), "jpg")).toBeNull();
    expect(dimensoesDaImagem(png(2, 1), "gif")).toBeNull();
  });

  it("mantém a proporção e respeita a altura máxima", () => {
    expect(tamanhoDaImagem({ largura: 2, altura: 1 }, 600, 400)).toEqual({ width: 600, height: 300 });
    expect(tamanhoDaImagem({ largura: 1, altura: 2 }, 600, 400)).toEqual({ width: 200, height: 400 });
  });

  it("a largura útil sai do sectPr do molde: A4 com margens de 1200 twips", () => {
    expect(larguraUtilTwips(new PizZip(ler(TEMPLATE_PROPOSTA_IA)).file("word/document.xml")!.asText())).toBe(9506);
  });
});
