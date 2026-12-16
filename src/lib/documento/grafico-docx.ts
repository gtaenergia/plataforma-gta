/**
 * Gráfico de colunas de um .docx desenhado em SVG.
 *
 * O docx-preview, que desenha o .docx no navegador para a impressão em PDF, não
 * sabe desenhar os gráficos nativos do Word: no lugar do gráfico fica uma caixa
 * vazia do tamanho dele. O gráfico guarda os próprios dados no .docx
 * (word/charts/chartN.xml: séries, categorias, valores e cores), então daqui sai
 * um SVG com esses dados, no lugar da caixa.
 *
 * Cobre o que os moldes da plataforma usam: colunas agrupadas (o "Geração ×
 * Consumo" do Solar), com eixo de valores, linhas de grade, título do eixo e
 * legenda embaixo. Outro tipo de gráfico devolve `null` e a caixa fica como está.
 *
 * As funções aqui são puras (texto entra, texto sai) para rodarem nos testes.
 */

export type SerieDeColunas = { nome: string; cor: string; valores: number[] };

export type GraficoDeColunas = {
  categorias: string[];
  series: SerieDeColunas[];
  /**
   * Título do gráfico, acima da área de plotagem (os gráficos das figuras da
   * proposta com IA têm; o do Solar não). `null` quando não há ou o Word o apagou.
   */
  titulo: { texto: string; tamanho: number; negrito: boolean; cor: string } | null;
  tituloEixoValores: string;
  legenda: boolean;
  /** Espaço entre os grupos, em % da largura de uma coluna (padrão do Word: 150). */
  gapWidth: number;
  /** Sobreposição entre as colunas de um grupo, em %; negativo afasta (padrão: 0). */
  overlap: number;
  /** Área do gráfico em frações do quadro (layout manual do Word), quando houver. */
  areaInterna: { x: number; y: number; w: number; h: number } | null;
};

/** Cores do Office para texto (tx1 65%) e grade/bordas (tx1 15%). */
const COR_TEXTO = "#595959";
const COR_GRADE = "#D9D9D9";
const FONTE = "Arial, Helvetica, sans-serif";

const ENTIDADES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodificarXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTIDADES[e] ?? m;
  });
}

function escaparSvg(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

/** Pontos `<c:pt idx="n"><c:v>…</c:v></c:pt>` de um bloco, na ordem do índice. */
function lerPontos(bloco: string): string[] {
  const pontos: string[] = [];
  for (const m of bloco.matchAll(/<c:pt idx="(\d+)"[^>]*>\s*<c:v>([^<]*)<\/c:v>/g)) {
    pontos[Number(m[1])] = decodificarXml(m[2]);
  }
  return Array.from(pontos, (p) => p ?? "");
}

/** Cores do tema do documento (accent1…accent6, dk1/lt1). */
export function coresDoTema(temaXml: string): Record<string, string> {
  const cores: Record<string, string> = { tx1: "000000", bg1: "FFFFFF", dk1: "000000", lt1: "FFFFFF" };
  for (const m of temaXml.matchAll(/<a:(accent[1-6]|dk[12]|lt[12]|hlink|folHlink)>\s*<a:(?:srgbClr val|sysClr[^>]*lastClr)="([0-9A-Fa-f]{6})"/g)) {
    cores[m[1]] = m[2].toUpperCase();
  }
  cores.tx1 = cores.dk1;
  cores.bg1 = cores.lt1;
  cores.tx2 = cores.dk2 ?? cores.tx1;
  cores.bg2 = cores.lt2 ?? cores.bg1;
  return cores;
}

/** Aplica lumMod/lumOff do DrawingML (luminância em HSL), como o Office. */
function ajustarLuminancia(hex: string, mod: number, off: number): string {
  const n = parseInt(hex, 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  let h = 0, s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h /= 6;
  }
  l = Math.min(1, Math.max(0, l * mod + off));
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const canal = (t: number) => {
    const u = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    const v = u < 1 / 6 ? p + (q - p) * 6 * u : u < 1 / 2 ? q : u < 2 / 3 ? p + (q - p) * (2 / 3 - u) * 6 : p;
    return Math.round(v * 255);
  };
  const [R, G, B] = s === 0 ? [l, l, l].map((v) => Math.round(v * 255)) : [canal(h + 1 / 3), canal(h), canal(h - 1 / 3)];
  return ((1 << 24) | (R << 16) | (G << 8) | B).toString(16).slice(1).toUpperCase();
}

/** Cor de preenchimento sólido de um `<c:spPr>`, já resolvida no tema. */
function corDoPreenchimento(spPr: string, tema: Record<string, string>): string | null {
  const fill = spPr.match(/<a:solidFill>([\s\S]*?)<\/a:solidFill>/)?.[1];
  if (!fill) return null;
  const rgb = fill.match(/<a:srgbClr val="([0-9A-Fa-f]{6})"/)?.[1];
  const esquema = fill.match(/<a:schemeClr val="(\w+)"/)?.[1];
  let cor = rgb?.toUpperCase() ?? (esquema ? tema[esquema] : undefined);
  if (!cor) return null;
  const mod = fill.match(/<a:lumMod val="(\d+)"/)?.[1];
  const off = fill.match(/<a:lumOff val="(\d+)"/)?.[1];
  if (mod || off) cor = ajustarLuminancia(cor, mod ? Number(mod) / 100000 : 1, off ? Number(off) / 100000 : 0);
  return `#${cor}`;
}

/** Cores que o Office dá às séries sem cor própria (accent1, accent2…). */
const SEM_COR = ["accent1", "accent2", "accent3", "accent4", "accent5", "accent6"];

/**
 * Lê um gráfico de colunas agrupadas do XML do gráfico. Qualquer outro tipo
 * (pizza, linha, barras deitadas, empilhado) devolve `null`.
 */
export function lerGraficoDeColunas(graficoXml: string, temaXml: string): GraficoDeColunas | null {
  const barras = graficoXml.match(/<c:barChart>([\s\S]*?)<\/c:barChart>/)?.[1];
  if (!barras) return null;
  if (barras.match(/<c:barDir val="(\w+)"/)?.[1] !== "col") return null;
  const agrupamento = barras.match(/<c:grouping val="(\w+)"/)?.[1] ?? "clustered";
  if (agrupamento !== "clustered") return null;
  const tema = coresDoTema(temaXml);

  let categorias: string[] = [];
  const series: SerieDeColunas[] = [];
  for (const [i, m] of [...barras.matchAll(/<c:ser>([\s\S]*?)<\/c:ser>/g)].entries()) {
    const ser = m[1];
    const tx = ser.match(/<c:tx>([\s\S]*?)<\/c:tx>/)?.[1] ?? "";
    const nome = decodificarXml(tx.match(/<c:v>([^<]*)<\/c:v>/)?.[1] ?? `Série ${i + 1}`);
    const spPr = ser.match(/<c:spPr>([\s\S]*?)<\/c:spPr>/)?.[1] ?? "";
    const cor = corDoPreenchimento(spPr, tema) ?? `#${tema[SEM_COR[i % SEM_COR.length]] ?? "4472C4"}`;
    const cat = ser.match(/<c:cat>([\s\S]*?)<\/c:cat>/)?.[1];
    if (cat && !categorias.length) categorias = lerPontos(cat);
    const val = ser.match(/<c:val>([\s\S]*?)<\/c:val>/)?.[1] ?? "";
    const valores = lerPontos(val).map((v) => Number(v) || 0);
    series.push({ nome, cor, valores });
  }
  if (!series.length) return null;
  const n = Math.max(categorias.length, ...series.map((s) => s.valores.length));
  if (!n) return null;
  categorias = Array.from({ length: n }, (_, i) => categorias[i] ?? String(i + 1));

  // O título do gráfico é filho direto de <c:chart>, antes da área de plotagem;
  // os títulos dos eixos ficam dentro dela e não entram aqui.
  const cabeca = graficoXml.match(/<c:chart>([\s\S]*?)<c:plotArea>/)?.[1] ?? "";
  const tituloApagado = /<c:autoTitleDeleted val="(1|true)"/.test(cabeca);
  const tituloDoGrafico = tituloApagado ? "" : (cabeca.match(/<c:title>([\s\S]*?)<\/c:title>/)?.[1] ?? "");
  const textoDoTitulo = tituloDoGrafico.match(/<c:tx>([\s\S]*?)<\/c:tx>/)?.[1] ?? "";
  const linhasDoTitulo = [...textoDoTitulo.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    .map((p) => decodificarXml([...p[1].matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join("")).trim())
    .filter(Boolean);
  const titulo = linhasDoTitulo.length
    ? {
        texto: linhasDoTitulo.join(" "),
        tamanho: Number(textoDoTitulo.match(/\bsz="(\d+)"/)?.[1] ?? 1400) / 100,
        negrito: /<a:(?:defRPr|rPr)\b[^>]*\bb="1"/.test(textoDoTitulo),
        cor: corDoPreenchimento(textoDoTitulo, tema) ?? COR_TEXTO,
      }
    : null;

  const eixoValores = graficoXml.match(/<c:valAx>([\s\S]*?)<\/c:valAx>/)?.[1] ?? "";
  const tituloXml = eixoValores.match(/<c:title>([\s\S]*?)<\/c:title>/)?.[1] ?? "";
  const tituloEixoValores = decodificarXml([...tituloXml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((t) => t[1]).join(""));

  const layout = graficoXml.match(/<c:plotArea>\s*<c:layout>([\s\S]*?)<\/c:layout>/)?.[1] ?? "";
  const frac = (k: string) => Number(layout.match(new RegExp(`<c:${k} val="([^"]+)"`))?.[1]);
  const [x, y, w, h] = ["x", "y", "w", "h"].map(frac);
  const areaInterna = [x, y, w, h].every((v) => Number.isFinite(v) && v >= 0) && w > 0 && h > 0 ? { x, y, w, h } : null;

  return {
    categorias,
    series,
    titulo,
    tituloEixoValores,
    legenda: /<c:legend>/.test(graficoXml),
    gapWidth: Number(barras.match(/<c:gapWidth val="(-?\d+)"/)?.[1] ?? 150),
    overlap: Number(barras.match(/<c:overlap val="(-?\d+)"/)?.[1] ?? 0),
    areaInterna,
  };
}

/** Escala "redonda" do eixo de valores: passo de 1, 2 ou 5 × 10ⁿ, uns dez intervalos. */
export function escalaDoEixo(maximo: number): { passo: number; topo: number } {
  if (!(maximo > 0)) return { passo: 1, topo: 1 };
  const bruto = maximo / 10;
  const ordem = 10 ** Math.floor(Math.log10(bruto));
  const norm = bruto / ordem;
  const passo = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * ordem;
  return { passo, topo: Math.ceil(maximo / passo - 1e-9) * passo };
}

const fmt = (v: number) => (Math.round(v * 100) / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 });
const n2 = (v: number) => Math.round(v * 100) / 100;

/** Largura aproximada de um texto em Arial, em pt (para centralizar a legenda). */
const larguraTexto = (s: string, tamanho: number) => s.length * tamanho * 0.52;

/** SVG do gráfico no tamanho do quadro do Word (em pt). */
export function svgDoGrafico(g: GraficoDeColunas, largura: number, altura: number): string {
  const W = n2(largura), H = n2(altura);
  const tamRotulo = 9, tamTitulo = 10;
  // Sem layout manual, a área de plotagem desce para dar lugar ao título do gráfico.
  const topoArea = g.titulo ? 10 + g.titulo.tamanho * 1.3 + 4 : 10;
  const area = g.areaInterna
    ? { x: g.areaInterna.x * W, y: g.areaInterna.y * H, w: g.areaInterna.w * W, h: g.areaInterna.h * H }
    : { x: g.tituloEixoValores ? 56 : 40, y: topoArea, w: W - (g.tituloEixoValores ? 56 : 40) - 12, h: H - topoArea - (g.legenda ? 44 : 24) };
  const base = area.y + area.h;
  const maximo = Math.max(0, ...g.series.flatMap((s) => s.valores));
  const { passo, topo } = escalaDoEixo(maximo);
  const yDe = (v: number) => base - (v / topo) * area.h;

  const partes: string[] = [];
  partes.push(`<rect x="0.375" y="0.375" width="${n2(W - 0.75)}" height="${n2(H - 0.75)}" fill="#FFFFFF" stroke="${COR_GRADE}" stroke-width="0.75"/>`);

  if (g.titulo) {
    partes.push(
      `<text x="${n2(W / 2)}" y="${n2(8 + g.titulo.tamanho)}" text-anchor="middle" font-size="${n2(g.titulo.tamanho)}"` +
        `${g.titulo.negrito ? ' font-weight="bold"' : ""} fill="${g.titulo.cor}">${escaparSvg(g.titulo.texto)}</text>`,
    );
  }

  // Grade e rótulos do eixo de valores.
  for (let v = 0; v <= topo + passo / 2; v += passo) {
    const y = n2(yDe(v));
    partes.push(`<line x1="${n2(area.x)}" y1="${y}" x2="${n2(area.x + area.w)}" y2="${y}" stroke="${COR_GRADE}" stroke-width="0.75"/>`);
    partes.push(`<text x="${n2(area.x - 4)}" y="${n2(y + tamRotulo * 0.35)}" text-anchor="end" font-size="${tamRotulo}">${escaparSvg(fmt(v))}</text>`);
  }
  if (g.tituloEixoValores) {
    const cx = n2(Math.max(tamTitulo, area.x - 4 - larguraTexto(fmt(topo), tamRotulo) - tamTitulo));
    const cy = n2(area.y + area.h / 2);
    partes.push(`<text x="${cx}" y="${cy}" text-anchor="middle" font-size="${tamTitulo}" transform="rotate(-90 ${cx} ${cy})">${escaparSvg(g.tituloEixoValores)}</text>`);
  }

  // Colunas: cada categoria é uma faixa; o grupo de colunas fica centrado nela.
  const nCat = g.categorias.length;
  const nSer = g.series.length;
  const faixa = area.w / nCat;
  const afasta = 1 - g.overlap / 100;
  const coluna = faixa / (1 + (nSer - 1) * afasta + g.gapWidth / 100);
  const grupo = coluna + (nSer - 1) * coluna * afasta;
  g.categorias.forEach((cat, i) => {
    const x0 = area.x + i * faixa + (faixa - grupo) / 2;
    g.series.forEach((s, j) => {
      const v = s.valores[i] ?? 0;
      if (!(v > 0)) return;
      const y = yDe(Math.min(v, topo));
      partes.push(`<rect x="${n2(x0 + j * coluna * afasta)}" y="${n2(y)}" width="${n2(coluna)}" height="${n2(base - y)}" fill="${s.cor}"/>`);
    });
    partes.push(`<text x="${n2(area.x + (i + 0.5) * faixa)}" y="${n2(base + tamRotulo + 4)}" text-anchor="middle" font-size="${tamRotulo}">${escaparSvg(cat)}</text>`);
  });
  partes.push(`<line x1="${n2(area.x)}" y1="${n2(base)}" x2="${n2(area.x + area.w)}" y2="${n2(base)}" stroke="${COR_GRADE}" stroke-width="0.75"/>`);

  // Legenda embaixo, centrada no quadro.
  if (g.legenda) {
    const quadrado = 6, folga = 4, entre = 14;
    const itens = g.series.map((s) => ({ s, w: quadrado + folga + larguraTexto(s.nome, tamRotulo) }));
    const total = itens.reduce((t, it) => t + it.w, 0) + entre * (itens.length - 1);
    let x = (W - total) / 2;
    const y = H - 8;
    for (const { s, w } of itens) {
      partes.push(`<rect x="${n2(x)}" y="${n2(y - quadrado)}" width="${quadrado}" height="${quadrado}" fill="${s.cor}"/>`);
      partes.push(`<text x="${n2(x + quadrado + folga)}" y="${n2(y)}" font-size="${tamRotulo}">${escaparSvg(s.nome)}</text>`);
      x += w + entre;
    }
  }

  // A cor do texto vai num <g>, não no <svg>: o CSS do docx-preview põe
  // `.docx svg { fill: transparent }`, que venceria o atributo do <svg> e
  // deixaria todo texto do gráfico invisível.
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}pt" height="${H}pt" viewBox="0 0 ${W} ${H}" role="img"><g font-family="${FONTE}" fill="${COR_TEXTO}">${partes.join("")}</g></svg>`;
}
