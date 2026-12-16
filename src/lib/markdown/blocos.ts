/**
 * Markdown em blocos, para a prévia da base de conhecimento da assistente.
 * Cobre o que se usa num texto de procedimento: títulos, parágrafos, listas
 * (com níveis), citação, bloco de código, tabela, linha divisória, **negrito**,
 * *itálico*, `código` e links.
 *
 * A tela desenha bloco a bloco e trecho a trecho, sem injetar HTML: o texto é
 * de quem escreveu o arquivo, e uma marcação `<script>` vira texto. Link só
 * vira link quando aponta para http(s), e-mail ou um caminho da plataforma.
 */

export type Trecho =
  | { tipo: "texto"; texto: string }
  | { tipo: "codigo"; texto: string }
  | { tipo: "negrito" | "italico"; filhos: Trecho[] }
  | { tipo: "link"; href: string; filhos: Trecho[] };

/** Uma lista; o item pode ter uma sublista (recuada), numerada ou não, independente da de cima. */
export interface ListaMd {
  tipo: "lista";
  ordenada: boolean;
  inicio: number;
  itens: { trechos: Trecho[]; sublista?: ListaMd }[];
}

export type BlocoMd =
  | { tipo: "titulo"; nivel: number; trechos: Trecho[] }
  | { tipo: "paragrafo"; linhas: Trecho[][] }
  | ListaMd
  | { tipo: "citacao"; linhas: Trecho[][] }
  | { tipo: "codigo"; texto: string }
  | { tipo: "tabela"; cabecalho: Trecho[][]; linhas: Trecho[][][] }
  | { tipo: "regua" };

/** O endereço que pode virar link; o resto continua texto. */
export function hrefSeguro(url: string): string | null {
  const u = url.trim();
  if (/^https?:\/\/[^\s]+$/i.test(u) || /^mailto:[^\s@]+@[^\s@]+$/i.test(u)) return u;
  if (/^\/(?!\/)[^\s]*$/.test(u)) return u;
  return null;
}

// Código primeiro (dentro dele nada é marcação); depois link, negrito e itálico.
const INLINE =
  /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?![\w*])|(?<![\w_])_(?![\s_])([^_\n]+?)(?<!\s)_(?![\w_])/g;

export function trechos(texto: string): Trecho[] {
  const saida: Trecho[] = [];
  let de = 0;
  for (const m of texto.matchAll(INLINE)) {
    if (m.index > de) saida.push({ tipo: "texto", texto: texto.slice(de, m.index) });
    if (m[1] !== undefined) saida.push({ tipo: "codigo", texto: m[1] });
    else if (m[2] !== undefined) {
      const href = hrefSeguro(m[3]);
      saida.push(href ? { tipo: "link", href, filhos: trechos(m[2]) } : { tipo: "texto", texto: m[2] });
    } else if (m[4] !== undefined || m[5] !== undefined) saida.push({ tipo: "negrito", filhos: trechos(m[4] ?? m[5]) });
    else saida.push({ tipo: "italico", filhos: trechos(m[6] ?? m[7]) });
    de = m.index + m[0].length;
  }
  if (de < texto.length) saida.push({ tipo: "texto", texto: texto.slice(de) });
  return saida;
}

const TITULO = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*)([-*+]|(\d{1,9})[.)])\s+(.*)$/;
const CERCA = /^\s{0,3}(```|~~~)/;
const REGUA = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const CITACAO = /^\s{0,3}>\s?(.*)$/;
const SEPARADOR_DA_TABELA = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

type ItemBruto = { recuo: number; numero?: string; trechos: Trecho[] };
const novaLista = (b: ItemBruto): ListaMd => ({ tipo: "lista", ordenada: b.numero !== undefined, inicio: b.numero !== undefined ? Number(b.numero) : 1, itens: [] });

/** Os itens na ordem em que vieram, com o recuo de cada um, viram listas dentro de listas. */
function montarLista(brutos: ItemBruto[]): ListaMd {
  const raiz = novaLista(brutos[0]);
  const pilha: { recuo: number; lista: ListaMd }[] = [{ recuo: brutos[0].recuo, lista: raiz }];
  for (const b of brutos) {
    while (pilha.length > 1 && b.recuo < pilha[pilha.length - 1].recuo) pilha.pop();
    const topo = pilha[pilha.length - 1];
    const pai = topo.lista.itens[topo.lista.itens.length - 1];
    if (b.recuo > topo.recuo && pai && pilha.length < 4) {
      pai.sublista ??= novaLista(b);
      pilha.push({ recuo: b.recuo, lista: pai.sublista });
    }
    pilha[pilha.length - 1].lista.itens.push({ trechos: b.trechos });
  }
  return raiz;
}

const celulas = (linha: string) =>
  linha
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => trechos(c.trim()));

export function blocosDoMarkdown(markdown: string): BlocoMd[] {
  const linhas = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocos: BlocoMd[] = [];
  let i = 0;

  while (i < linhas.length) {
    const linha = linhas[i];
    if (!linha.trim()) {
      i++;
      continue;
    }

    const cerca = CERCA.exec(linha);
    if (cerca) {
      const corpo: string[] = [];
      i++;
      while (i < linhas.length && !linhas[i].trimStart().startsWith(cerca[1])) corpo.push(linhas[i++]);
      i++; // a cerca que fecha (ou o fim do texto)
      blocos.push({ tipo: "codigo", texto: corpo.join("\n") });
      continue;
    }

    const titulo = TITULO.exec(linha);
    if (titulo) {
      blocos.push({ tipo: "titulo", nivel: titulo[1].length, trechos: trechos(titulo[2]) });
      i++;
      continue;
    }

    if (REGUA.test(linha)) {
      blocos.push({ tipo: "regua" });
      i++;
      continue;
    }

    if (linha.includes("|") && i + 1 < linhas.length && SEPARADOR_DA_TABELA.test(linhas[i + 1])) {
      const cabecalho = celulas(linha);
      const corpo: Trecho[][][] = [];
      i += 2;
      while (i < linhas.length && linhas[i].includes("|") && linhas[i].trim()) corpo.push(celulas(linhas[i++]));
      blocos.push({ tipo: "tabela", cabecalho, linhas: corpo });
      continue;
    }

    if (CITACAO.test(linha)) {
      const corpo: Trecho[][] = [];
      while (i < linhas.length && CITACAO.test(linhas[i])) corpo.push(trechos(CITACAO.exec(linhas[i++])![1]));
      blocos.push({ tipo: "citacao", linhas: corpo });
      continue;
    }

    if (ITEM.test(linha)) {
      const brutos: ItemBruto[] = [];
      while (i < linhas.length && linhas[i].trim()) {
        const m = ITEM.exec(linhas[i]);
        if (m) {
          brutos.push({ recuo: m[1].replace(/\t/g, "    ").length, numero: m[3], trechos: trechos(m[4]) });
        } else if (/^\s+\S/.test(linhas[i]) && brutos.length) {
          // Continuação do item anterior (linha recuada).
          const ultimo = brutos[brutos.length - 1];
          ultimo.trechos = [...ultimo.trechos, { tipo: "texto", texto: " " }, ...trechos(linhas[i].trim())];
        } else break;
        i++;
      }
      blocos.push(montarLista(brutos));
      continue;
    }

    const paragrafo: Trecho[][] = [];
    while (
      i < linhas.length &&
      linhas[i].trim() &&
      !CERCA.test(linhas[i]) &&
      !TITULO.test(linhas[i]) &&
      !REGUA.test(linhas[i]) &&
      !CITACAO.test(linhas[i]) &&
      !ITEM.test(linhas[i]) &&
      !(linhas[i].includes("|") && i + 1 < linhas.length && SEPARADOR_DA_TABELA.test(linhas[i + 1]))
    ) {
      paragrafo.push(trechos(linhas[i].trim()));
      i++;
    }
    // Garantia contra laço sem fim: uma linha que nenhuma regra aceitou vira parágrafo sozinha.
    if (paragrafo.length === 0) paragrafo.push(trechos(linhas[i++].trim()));
    blocos.push({ tipo: "paragrafo", linhas: paragrafo });
  }
  return blocos;
}
