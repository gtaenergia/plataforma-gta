import { lerGraficoDeColunas, svgDoGrafico } from "./grafico-docx";

/**
 * PDF de uma proposta pela impressão do navegador.
 *
 * O .docx gerado é desenhado no próprio navegador (docx-preview, a mesma
 * biblioteca da prévia da Proposta com IA) e vai para a janela de impressão,
 * onde a pessoa escolhe "Salvar como PDF". Nada sai para serviço de fora.
 *
 * O docx-preview desenha o documento como uma folha comprida, com o cabeçalho
 * só no topo e o rodapé só no fim. Para o papel ficar como o Word deixa:
 * - o cabeçalho (logo e contatos) vai no <thead> de uma tabela que envolve o
 *   documento, e o navegador repete o <thead> no alto de cada página;
 * - o rodapé vai na margem da página (@page @bottom-center), onde o navegador
 *   numera as páginas ("Página 2 de 5") com counter(page) e counter(pages);
 * - as margens e o tamanho do papel saem das medidas da seção do .docx.
 * O que o docx-preview não desenha (os gráficos nativos do Word) é desenhado
 * aqui a partir dos dados do próprio arquivo (ver grafico-docx.ts).
 */

export type MedidasDaPagina = {
  /** Tamanho do papel, como o docx-preview escreve (ex.: "595.3pt"). */
  largura: string;
  altura: string;
  /** Margens da página, em px. A de cima é a distância do cabeçalho à borda. */
  margemSup: number;
  margemDir: number;
  margemInf: number;
  margemEsq: number;
  /** Altura mínima do cabeçalho: o corpo começa na margem de cima do .docx. */
  alturaCabecalho: number;
};

export type RodapeImpresso = {
  /** Valor da propriedade CSS `content` (texto e contadores de página). */
  conteudo: string;
  fonte: string;
  tamanho: string;
  cor: string;
  /** Linha acima do rodapé (ex.: "1.33px solid rgb(242, 101, 34)"), se houver. */
  borda: string | null;
  /** Distância do rodapé à borda de baixo da página, em px. */
  distancia: number;
};

/** Texto como string CSS entre aspas. */
export function stringCss(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/[\r\n]+/g, " ")}"`;
}

/**
 * O rodapé dos moldes termina em "Página 1 de 2": os números são os que o Word
 * guardou da última vez que salvou o molde, não os desta proposta. Esse final
 * vira os contadores de página do navegador.
 */
export function conteudoDoRodape(texto: string): string {
  const limpo = texto.replace(/\s+/g, " ").trim();
  const m = limpo.match(/^(.*?)\d+(\s+de\s+)\d+$/i);
  return m ? `${stringCss(m[1])} counter(page) ${stringCss(m[2])} counter(pages)` : stringCss(limpo);
}

const px = (v: number) => `${Math.round(v * 100) / 100}px`;

/** CSS da página impressa. */
export function cssDeImpressao(m: MedidasDaPagina, rodape: RodapeImpresso | null): string {
  const margem = rodape
    ? `@bottom-center { content: ${rodape.conteudo}; font-family: ${rodape.fonte}; font-size: ${rodape.tamanho}; color: ${rodape.cor};
        text-align: center; vertical-align: bottom; padding-bottom: ${px(rodape.distancia)};${rodape.borda ? ` border-top: ${rodape.borda};` : ""} }`
    : "";
  return `
@page { size: ${m.largura} ${m.altura}; margin: ${px(m.margemSup)} ${px(m.margemDir)} ${px(m.margemInf)} ${px(m.margemEsq)}; ${margem} }
html, body { margin: 0; padding: 0; background: #fff; }
body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
section.docx { display: block !important; overflow: visible !important; padding: 0 !important; width: auto !important;
  min-height: 0 !important; box-shadow: none !important; margin: 0 !important; background: #fff !important; }
table.impressao-docx { width: 100%; border-collapse: collapse; }
table.impressao-docx > thead > tr > td, table.impressao-docx > tbody > tr > td { padding: 0; border: 0; vertical-align: top; }
table.impressao-docx > thead > tr > td { height: ${px(m.alturaCabecalho)}; }
table.impressao-docx > thead header { margin: 0 !important; min-height: 0 !important; }
article tr { break-inside: avoid; }
`;
}

/**
 * O texto do rodapé entra num `<style>`, que o navegador fecha no primeiro
 * `</style` que encontrar — mesmo dentro de aspas. A barra invertida some na
 * leitura do CSS e impede que o texto do documento saia dali como HTML.
 */
const semFecharEstilo = (css: string) => css.replace(/<(?=\/|!)/g, "\\3c ");

/**
 * Deixa só link de página, e-mail ou âncora. Um .docx pode trazer
 * `javascript:` no endereço, e o docx-preview o copia como veio.
 */
export function tirarLinksInseguros(raiz: HTMLElement): void {
  for (const a of raiz.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    if (!/^(https?:|mailto:|#)/i.test(a.getAttribute("href") ?? "")) a.removeAttribute("href");
  }
}

const escaparHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);

/** Documento HTML completo que vai para a impressão. */
export function htmlDeImpressao(p: { titulo: string; estilos: string; css: string; cabecalho: string; corpo: string }): string {
  return (
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${escaparHtml(p.titulo)}</title>` +
    `${p.estilos}<style>${semFecharEstilo(p.css)}</style></head><body><section class="docx"><table class="impressao-docx">` +
    (p.cabecalho ? `<thead><tr><td>${p.cabecalho}</td></tr></thead>` : "") +
    `<tbody><tr><td>${p.corpo}</td></tr></tbody></table></section></body></html>`
  );
}

/** "475.3pt" / "12px" → pt. */
function emPt(valor: string): number {
  const n = parseFloat(valor);
  if (!Number.isFinite(n)) return 0;
  return valor.trim().endsWith("px") ? n * 0.75 : n;
}

/** Atributos de cada <Relationship> do .rels: Id → caminho da parte dentro do zip. */
function alvosDasRelacoes(rels: string): Map<string, string> {
  const mapa = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = m[1].match(/\bId="([^"]+)"/)?.[1];
    const alvo = m[1].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && alvo) mapa.set(id, alvo.startsWith("/") ? alvo.slice(1) : `word/${alvo}`);
  }
  return mapa;
}

/**
 * Troca as caixas vazias que o docx-preview deixa no lugar dos gráficos pelo
 * SVG do gráfico. Só age quando o número de caixas vazias bate com o de
 * gráficos do documento: na dúvida, a caixa fica como está.
 *
 * Serve à impressão (aqui) e à prévia da proposta com IA (LeitorDocx), que
 * passam o elemento onde o docx-preview desenhou e o próprio arquivo.
 */
export async function desenharGraficos(corpo: HTMLElement, arquivo: Blob): Promise<void> {
  const vazias = Array.from(corpo.querySelectorAll<HTMLElement>("div")).filter(
    (d) => d.style.display === "inline-block" && d.style.position === "relative" && d.childElementCount === 0 && !!d.style.width && !!d.style.height,
  );
  if (!vazias.length) return;
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(arquivo);
  const documento = await zip.file("word/document.xml")?.async("string");
  const rels = await zip.file("word/_rels/document.xml.rels")?.async("string");
  const nomeTema = Object.keys(zip.files).find((n) => /^word\/theme\/theme\d*\.xml$/.test(n));
  const tema = nomeTema ? await zip.file(nomeTema)!.async("string") : "";
  if (!documento || !rels) return;
  const alvos = alvosDasRelacoes(rels);
  const ids = [...new Set([...documento.matchAll(/<c:chart\b[^>]*\br:id="([^"]+)"/g)].map((m) => m[1]))];
  if (ids.length !== vazias.length) return;
  await Promise.all(
    ids.map(async (id, i) => {
      const parte = alvos.get(id);
      const xml = parte ? await zip.file(parte)?.async("string") : undefined;
      const grafico = xml ? lerGraficoDeColunas(xml, tema) : null;
      if (grafico) vazias[i].innerHTML = svgDoGrafico(grafico, emPt(vazias[i].style.width), emPt(vazias[i].style.height));
    }),
  );
}

/** Desenha o .docx e devolve o HTML pronto para imprimir. */
export async function montarHtmlDeImpressao(arquivo: Blob, titulo: string): Promise<string> {
  // Carregado só aqui: a biblioteca é grande e só é usada na hora do PDF.
  const { renderAsync } = await import("docx-preview");
  const palco = document.createElement("div");
  palco.setAttribute("aria-hidden", "true");
  palco.style.cssText = "position:fixed;left:-100000px;top:0;visibility:hidden;pointer-events:none;";
  const estilos = document.createElement("div");
  const corpo = document.createElement("div");
  palco.append(estilos, corpo);
  document.body.append(palco);
  try {
    await renderAsync(arquivo, corpo, estilos, {
      className: "docx",
      inWrapper: false,
      // Uma folha só: quem quebra as páginas é o navegador, na impressão.
      breakPages: false,
      ignoreLastRenderedPageBreak: true,
      renderHeaders: true,
      renderFooters: true,
      useBase64URL: true,
      // HTML embutido no .docx rodaria script na origem da plataforma.
      renderAltChunks: false,
    });
    const secao = corpo.querySelector<HTMLElement>("section.docx");
    if (!secao) throw new Error("O documento não pôde ser lido para o PDF.");
    tirarLinksInseguros(corpo);
    const cabecalho = secao.querySelector<HTMLElement>(":scope > header");
    const artigo = secao.querySelector<HTMLElement>(":scope > article");
    const rodape = secao.querySelector<HTMLElement>(":scope > footer");
    if (artigo) await desenharGraficos(artigo, arquivo);

    const n = (v: string) => parseFloat(v) || 0;
    const cs = getComputedStyle(secao);
    const [sup, dir, inf, esq] = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(n);
    // O docx-preview puxa o cabeçalho para dentro da margem com margin-top
    // negativo: margem − |margin-top| é a distância do cabeçalho à borda.
    const distCabecalho = cabecalho ? Math.max(0, sup + n(getComputedStyle(cabecalho).marginTop)) : sup;
    let impresso: RodapeImpresso | null = null;
    if (rodape?.textContent?.trim()) {
      const span = rodape.querySelector("span") ?? rodape;
      const paragrafo = rodape.querySelector("p") ?? rodape;
      const sc = getComputedStyle(span);
      const pc = getComputedStyle(paragrafo);
      impresso = {
        conteudo: conteudoDoRodape(rodape.textContent),
        fonte: sc.fontFamily,
        tamanho: sc.fontSize,
        cor: sc.color,
        borda: pc.borderTopStyle !== "none" && n(pc.borderTopWidth) > 0 ? `${pc.borderTopWidth} ${pc.borderTopStyle} ${pc.borderTopColor}` : null,
        distancia: Math.max(0, inf + n(getComputedStyle(rodape).marginBottom)),
      };
    }
    const css = cssDeImpressao(
      {
        largura: secao.style.width || "595.3pt",
        altura: secao.style.minHeight || "841.9pt",
        margemSup: distCabecalho,
        margemDir: dir,
        margemInf: inf,
        margemEsq: esq,
        alturaCabecalho: Math.max(0, sup - distCabecalho),
      },
      impresso,
    );
    const folhas = Array.from(estilos.querySelectorAll("style"), (e) => `<style>${semFecharEstilo(e.textContent ?? "")}</style>`).join("");
    return htmlDeImpressao({ titulo, estilos: folhas, css, cabecalho: cabecalho?.outerHTML ?? "", corpo: artigo?.outerHTML ?? "" });
  } finally {
    palco.remove();
  }
}

/**
 * Abre a janela de impressão do navegador com o .docx desenhado. O título vira
 * o nome sugerido do PDF.
 */
export async function imprimirDocx(arquivo: Blob, titulo: string): Promise<void> {
  const html = await montarHtmlDeImpressao(arquivo, titulo);
  document.querySelectorAll("iframe[data-impressao-docx]").forEach((f) => f.remove());
  const quadro = document.createElement("iframe");
  quadro.setAttribute("data-impressao-docx", "");
  quadro.setAttribute("aria-hidden", "true");
  quadro.tabIndex = -1;
  quadro.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  const carregado = new Promise<void>((ok) => quadro.addEventListener("load", () => ok(), { once: true }));
  quadro.srcdoc = html;
  document.body.append(quadro);
  await carregado;
  const janela = quadro.contentWindow;
  const doc = quadro.contentDocument;
  if (!janela || !doc) throw new Error("O navegador não abriu a impressão.");
  await doc.fonts?.ready;
  await Promise.all(Array.from(doc.images, (img) => img.decode().catch(() => undefined)));
  // Alguns navegadores sugerem o nome do PDF pelo título da página principal.
  const tituloOriginal = document.title;
  const restaurar = () => {
    document.title = tituloOriginal;
  };
  document.title = titulo;
  janela.addEventListener(
    "afterprint",
    () => {
      restaurar();
      quadro.remove();
    },
    { once: true },
  );
  janela.focus();
  janela.print();
  // No computador a janela de impressão segura o script até fechar; o título
  // volta logo depois. No celular ela não segura, e o afterprint faz o resto.
  restaurar();
}
