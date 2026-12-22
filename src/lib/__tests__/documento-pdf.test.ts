import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import PizZip from "pizzip";
import { coresDoTema, escalaDoEixo, lerGraficoDeColunas, svgDoGrafico } from "@/lib/documento/grafico-docx";
import { conteudoDoRodape, cssDeImpressao, htmlDeImpressao, stringCss } from "@/lib/documento/impressao";

/**
 * PDF pela impressão do navegador (Gerar PDF).
 *
 * O desenho do .docx é do docx-preview, no navegador; aqui fica o que é nosso:
 * o gráfico que ele não desenha, o rodapé com a numeração das páginas e o CSS
 * que põe o cabeçalho em todas as páginas.
 */

const molde = (rel: string) => new PizZip(fs.readFileSync(path.join(process.cwd(), rel)));

describe("gráfico de colunas do .docx", () => {
  const zip = molde("src/services/solar/template.docx");
  const tema = zip.file("word/theme/theme1.xml")!.asText();
  const grafico = zip.file("word/charts/chart1.xml")!.asText();

  it("lê o Geração × Consumo do molde do Solar: séries, meses, cores do tema e título do eixo", () => {
    const g = lerGraficoDeColunas(grafico, tema)!;
    expect(g).not.toBeNull();
    expect(g.series.map((s) => s.nome)).toEqual(["Geração", "Consumo"]);
    // Os meses ficam no próprio molde (a planilha de origem é externa); já vieram metade em inglês.
    expect(g.categorias).toEqual(["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"]);
    // Sem mínimo fixo, o Word começava o eixo perto do menor valor (780 kWh) e
    // exagerava a diferença entre geração e consumo; o PDF já começa em zero.
    expect(grafico).toMatch(/<c:valAx>[\s\S]*?<c:scaling><c:orientation val="minMax"\/><c:min val="0"\/><\/c:scaling>/);
    expect(g.series.every((s) => s.valores.length === 12)).toBe(true);
    // accent1 e accent2 do tema do documento.
    const cores = coresDoTema(tema);
    expect(g.series.map((s) => s.cor)).toEqual([`#${cores.accent1}`, `#${cores.accent2}`]);
    expect(g.tituloEixoValores).toBe("Energia (kWh)");
    expect(g.legenda).toBe(true);
    expect(g.gapWidth).toBe(219);
    expect(g.overlap).toBe(-27);
    expect(g.areaInterna).not.toBeNull();
  });

  it("desenha uma coluna por mês e série, com legenda e título do eixo", () => {
    const g = lerGraficoDeColunas(grafico, tema)!;
    g.series[0].valores = g.series[0].valores.map(() => 838);
    g.series[1].valores = g.series[1].valores.map(() => 800);
    const svg = svgDoGrafico(g, 475.3, 291.75);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain('width="475.3pt"');
    // 24 colunas + 2 quadradinhos da legenda + o fundo.
    expect(svg.match(/<rect /g)).toHaveLength(24 + 2 + 1);
    expect(svg).toContain("Energia (kWh)");
    expect(svg).toContain(">Geração<");
    // Eixo de 0 a 900, de 100 em 100: o maior valor (838) cabe abaixo do topo.
    expect(svg).toContain(">900<");
    expect(svg).not.toContain(">1.000<");
  });

  it("escapa texto das séries e ignora coluna sem valor", () => {
    const xml = `<c:chartSpace><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>
      <c:ser><c:tx><c:v>A &amp; B &lt;1&gt;</c:v></c:tx><c:spPr><a:solidFill><a:srgbClr val="ff0000"/></a:solidFill></c:spPr>
      <c:cat><c:strCache><c:pt idx="0"><c:v>X</c:v></c:pt><c:pt idx="1"><c:v>Y</c:v></c:pt></c:strCache></c:cat>
      <c:val><c:numCache><c:pt idx="0"><c:v>5</c:v></c:pt><c:pt idx="1"><c:v>0</c:v></c:pt></c:numCache></c:val></c:ser>
      </c:barChart></c:plotArea></c:chart></c:chartSpace>`;
    const g = lerGraficoDeColunas(xml, "")!;
    expect(g.series[0]).toEqual({ nome: "A & B <1>", cor: "#FF0000", valores: [5, 0] });
    expect(g.legenda).toBe(false);
    const svg = svgDoGrafico(g, 300, 200);
    expect(svg).not.toContain("A & B");
    // Fundo + 1 coluna (a de valor zero não é desenhada).
    expect(svg.match(/<rect /g)).toHaveLength(2);
  });

  it("aplica lumMod/lumOff do Office às cores do tema", () => {
    const xml = `<c:barChart><c:barDir val="col"/><c:ser><c:tx><c:v>S</c:v></c:tx>
      <c:spPr><a:solidFill><a:schemeClr val="tx1"><a:lumMod val="65000"/><a:lumOff val="35000"/></a:schemeClr></a:solidFill></c:spPr>
      <c:val><c:numCache><c:pt idx="0"><c:v>1</c:v></c:pt></c:numCache></c:val></c:ser></c:barChart>`;
    expect(lerGraficoDeColunas(xml, "")!.series[0].cor).toBe("#595959");
  });

  it("devolve null para o que não sabe desenhar: pizza, barras deitadas, empilhado", () => {
    expect(lerGraficoDeColunas("<c:pieChart></c:pieChart>", "")).toBeNull();
    expect(lerGraficoDeColunas('<c:barChart><c:barDir val="bar"/><c:ser></c:ser></c:barChart>', "")).toBeNull();
    expect(lerGraficoDeColunas('<c:barChart><c:barDir val="col"/><c:grouping val="stacked"/><c:ser></c:ser></c:barChart>', "")).toBeNull();
  });

  it("escala do eixo em passos redondos, com uns dez intervalos", () => {
    expect(escalaDoEixo(838)).toEqual({ passo: 100, topo: 900 });
    expect(escalaDoEixo(1200)).toEqual({ passo: 200, topo: 1200 });
    expect(escalaDoEixo(45000)).toEqual({ passo: 5000, topo: 45000 });
    expect(escalaDoEixo(7.5)).toEqual({ passo: 1, topo: 8 });
    expect(escalaDoEixo(0)).toEqual({ passo: 1, topo: 1 });
  });
});

describe("moldes sem vínculo externo", () => {
  // O gráfico do Solar apontava para uma planilha num OneDrive pessoal, com o
  // nome de outro cliente no caminho, e esse caminho ia em toda proposta.
  it.each(["src/services/solar/template.docx", "src/services/_shared/template-servicos.docx", "src/services/carregador/template.docx"])(
    "%s",
    (rel) => {
      const zip = molde(rel);
      for (const nome of Object.keys(zip.files).filter((n) => n.endsWith(".rels"))) {
        expect(zip.file(nome)!.asText(), nome).not.toMatch(/TargetMode="External"/);
      }
      for (const nome of Object.keys(zip.files).filter((n) => /^word\/charts\/chart\d+\.xml$/.test(n))) {
        expect(zip.file(nome)!.asText(), nome).not.toContain("<c:externalData");
      }
    },
  );
});

describe("página impressa", () => {
  it("o 'Página 1 de 2' guardado no molde vira a numeração do navegador", () => {
    expect(conteudoDoRodape("GTA Energia Ltda  |  CNPJ 59.214.861/0001-15  |  Goiânia/GO  —  Página  1  de  2")).toBe(
      '"GTA Energia Ltda | CNPJ 59.214.861/0001-15 | Goiânia/GO — Página " counter(page) " de " counter(pages)',
    );
    expect(conteudoDoRodape("Só o endereço")).toBe('"Só o endereço"');
  });

  it("aspas e barras do texto não quebram o CSS", () => {
    expect(stringCss('a "b" \\ c')).toBe('"a \\"b\\" \\\\ c"');
  });

  it("o texto do documento não fecha o <style> para virar HTML", () => {
    const css = cssDeImpressao(
      { largura: "1pt", altura: "1pt", margemSup: 0, margemDir: 0, margemInf: 0, margemEsq: 0, alturaCabecalho: 0 },
      { conteudo: conteudoDoRodape("</style><script>alert(1)</script>"), fonte: "x</STYLE>", tamanho: "1px", cor: "red", borda: null, distancia: 0 },
    );
    const html = htmlDeImpressao({ titulo: "t", estilos: "", css, cabecalho: "", corpo: "" });
    expect(html.match(/<\/style/gi)).toHaveLength(1);
    expect(html).toContain("\\3c /style>");
  });

  it("CSS: papel e margens do .docx; rodapé na margem só quando existe", () => {
    const medidas = { largura: "595.3pt", altura: "841.9pt", margemSup: 47.2, margemDir: 80, margemInf: 80, margemEsq: 80, alturaCabecalho: 32.8 };
    const rodape = { conteudo: '"x " counter(page)', fonte: "Arial", tamanho: "10.6667px", cor: "rgb(136, 136, 136)", borda: "1.33px solid rgb(242, 101, 34)", distancia: 47.2 };
    const css = cssDeImpressao(medidas, rodape);
    expect(css).toContain("size: 595.3pt 841.9pt");
    expect(css).toContain("margin: 47.2px 80px 80px 80px");
    expect(css).toContain('@bottom-center { content: "x " counter(page)');
    expect(css).toContain("border-top: 1.33px solid rgb(242, 101, 34)");
    expect(css).toContain("height: 32.8px");
    expect(cssDeImpressao(medidas, null)).not.toContain("@bottom-center");
  });

  it("o cabeçalho vai no <thead>, que o navegador repete em cada página", () => {
    const html = htmlDeImpressao({ titulo: "GTA-2026-<X>-001", estilos: "<style>.a{}</style>", css: "p{}", cabecalho: "<header>logo</header>", corpo: "<article>texto</article>" });
    expect(html).toContain("<title>GTA-2026-&lt;X&gt;-001</title>");
    expect(html).toContain("<thead><tr><td><header>logo</header></td></tr></thead>");
    expect(html).toContain("<tbody><tr><td><article>texto</article></td></tr></tbody>");
    expect(htmlDeImpressao({ titulo: "t", estilos: "", css: "", cabecalho: "", corpo: "<article/>" })).not.toContain("<thead>");
  });
});

describe("Gerar PDF em todas as telas que geram proposta", () => {
  // Quem chama o /api/gerar entrega o arquivo por entregarDocumento: é o que
  // dá a opção de PDF. Uma tela nova que baixe o .docx por conta própria
  // ficaria sem ela.
  const telas = [
    "src/components/carregador/CarregadorConfigurator.tsx",
    "src/components/execucao-subestacao/ExecucaoSubestacaoConfigurator.tsx",
    "src/components/mao-de-obra/MaoDeObraConfigurator.tsx",
    "src/components/projeto-bt/ProjetoBtConfigurator.tsx",
    "src/components/qgbt/QgbtConfigurator.tsx",
    "src/components/rede-mt/RedeMtConfigurator.tsx",
    "src/components/ServicoSimplesConfigurator.tsx",
    "src/components/solar/SolarConfigurator.tsx",
    "src/components/spda/SpdaConfigurator.tsx",
    "src/components/subestacao/SubestacaoConfigurator.tsx",
  ];
  it.each(telas)("%s", (rel) => {
    const fonte = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
    expect(fonte).toContain('fetch("/api/gerar"');
    expect(fonte).toContain("entregarDocumento(res, formato,");
    expect(fonte).toContain("<BotoesGerar ");
    expect(fonte).not.toContain("res.blob()");
  });

  it("a conversa da Proposta com IA também", () => {
    const fonte = fs.readFileSync(path.join(process.cwd(), "src/components/proposta-ia/conversa/Conversa.tsx"), "utf8");
    expect(fonte).toContain('entregarDocumento(res, "pdf",');
  });
});
