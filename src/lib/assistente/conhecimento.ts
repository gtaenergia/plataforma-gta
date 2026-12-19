import { z } from "zod";

/**
 * A base de conhecimento da assistente: arquivos em Markdown, escritos pelos
 * administradores, com o que é da GTA e não está nos dados da plataforma —
 * procedimentos, regras, como a empresa faz cada coisa. Pedido do dono,
 * 16/12/2026 ("um lugar para colocar conhecimento, arquivos em MD que seriam o
 * cérebro dessa assistente").
 *
 * Como a assistente usa: a lista dos arquivos ATIVOS (título e descrição) vai
 * sempre nas instruções, num bloco próprio com ponto de cache
 * (`indiceDoConhecimento`); o conteúdo só é lido quando a pergunta pede, pela
 * consulta `consultar_conhecimento`. Assim a base cresce sem que cada pergunta
 * pague a leitura de todos os arquivos.
 *
 * Só administradores editam: o que está aqui orienta as respostas para toda a
 * equipe. E tudo o que está aqui pode ser lido por qualquer pessoa que use a
 * assistente — não é lugar de dado pessoal.
 *
 * Este módulo é puro (sem I/O): vale no servidor e no navegador.
 */

export const MAX_ARQUIVOS_CONHECIMENTO = 200;
/** Por arquivo: umas 25 páginas de texto. Cada leitura é texto que o modelo lê, e paga-se por ele. */
export const MAX_CARACTERES_CONHECIMENTO = 60_000;
export const MAX_TITULO_CONHECIMENTO = 100;
export const MAX_DESCRICAO_CONHECIMENTO = 240;
/** O que o campo de envio aceita: Markdown, e texto simples, que é Markdown sem marcação. */
export const EXTENSOES_CONHECIMENTO = [".md", ".markdown", ".txt"];

export interface ArquivoDeConhecimento {
  id: string;
  titulo: string;
  /** Do que o arquivo trata. É por ela que a assistente decide abrir o arquivo. */
  descricao: string;
  /** O texto em Markdown. */
  conteudo: string;
  /** Inativo: fica guardado, mas some da lista da assistente. */
  ativo: boolean;
  criadoEm: string;
  atualizadoEm: string;
  /** E-mail de quem gravou por último. */
  atualizadoPor: string;
  /** O nome na hora da gravação; a tela prefere o do cadastro atual. */
  atualizadoPorNome: string;
}

/** O que a lista da tela mostra: sem o conteúdo, com o tamanho dele. */
export type ResumoDoConhecimento = Omit<ArquivoDeConhecimento, "conteudo"> & { caracteres: number };

/** O que a assistente vê sempre: título e descrição de cada arquivo ativo. */
export interface ItemDoIndice {
  titulo: string;
  descricao: string;
}

export const resumoDoArquivo = ({ conteudo, ...resto }: ArquivoDeConhecimento): ResumoDoConhecimento => ({ ...resto, caracteres: conteudo.length });

/** Fim de linha do Windows e o BOM saem; o texto fica como foi escrito. */
export function limparConteudo(texto: string): string {
  return texto.replace(/^﻿/, "").replace(/\r\n?/g, "\n").trimEnd();
}

const titulo = z
  .string()
  .trim()
  .min(3, "Dê um título ao arquivo (ao menos 3 caracteres).")
  .max(MAX_TITULO_CONHECIMENTO, `O título passa de ${MAX_TITULO_CONHECIMENTO} caracteres.`);
const descricao = z
  .string()
  .trim()
  .min(3, "Escreva em uma linha do que o arquivo trata.")
  .max(MAX_DESCRICAO_CONHECIMENTO, `A descrição passa de ${MAX_DESCRICAO_CONHECIMENTO} caracteres.`);
const conteudo = z
  .string()
  .transform(limparConteudo)
  .refine((s) => s.trim().length > 0, "O arquivo está vazio.")
  .refine((s) => s.length <= MAX_CARACTERES_CONHECIMENTO, `O conteúdo passa de ${MAX_CARACTERES_CONHECIMENTO.toLocaleString("pt-BR")} caracteres.`);

export const novoConhecimentoSchema = z.object({ titulo, descricao, conteudo, ativo: z.boolean().default(true) });
export const alterarConhecimentoSchema = z.object({ titulo, descricao, conteudo, ativo: z.boolean() }).partial();

export type NovoConhecimento = z.infer<typeof novoConhecimentoSchema>;
export type AlteracaoDoConhecimento = z.infer<typeof alterarConhecimentoSchema>;

/** Sem acento, sem caixa e com espaço simples. */
export function normalizar(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Dois arquivos não podem ter o mesmo título: é pelo título que a assistente pede o arquivo. */
export const chaveDoTitulo = (t: string) => normalizar(t);

export const ordenarPorTitulo = <T extends { titulo: string }>(lista: T[]): T[] => [...lista].sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));

/**
 * O bloco das instruções com a lista dos arquivos ativos, ou `null` se não há
 * nenhum. A ordem é fixa (por título): o texto entra no prefixo que a API
 * guarda em cache, e só muda quando alguém mexe na base.
 */
export function indiceDoConhecimento(itens: ItemDoIndice[]): string | null {
  if (itens.length === 0) return null;
  return [
    "Base de conhecimento da GTA: os arquivos ativos, um por linha, com o título entre aspas e do que ele trata. Para ler um arquivo, chame consultar_conhecimento com o título exato.",
    ...ordenarPorTitulo(itens).map((i) => `- "${i.titulo}": ${i.descricao}`),
  ].join("\n");
}

/**
 * O arquivo pedido pelo título: primeiro o título exato (sem acento e sem
 * caixa); depois, se um só título contém o que foi pedido (ou está contido
 * nele), esse. Ambíguo ou inexistente devolve `null`.
 */
export function acharPeloTitulo<T extends { titulo: string }>(arquivos: T[], pedido: string): T | null {
  const alvo = chaveDoTitulo(pedido.replace(/^["“”']+|["“”']+$/g, ""));
  if (!alvo) return null;
  const exato = arquivos.find((a) => chaveDoTitulo(a.titulo) === alvo);
  if (exato) return exato;
  const parecidos = arquivos.filter((a) => {
    const k = chaveDoTitulo(a.titulo);
    return k.includes(alvo) || alvo.includes(k);
  });
  return parecidos.length === 1 ? parecidos[0] : null;
}

/**
 * Normaliza mantendo cada posição: um caractere do texto vira exatamente um.
 * É o que deixa recortar o trecho do texto ORIGINAL a partir de onde a busca
 * (sem acento) achou o termo.
 */
const letraNormalizada = new Map<string, string>();
function normalizarPosicao(s: string): string {
  // Letra a letra, com atalho para o ASCII e memória das outras: os documentos lidos chegam a centenas de milhares de caracteres.
  const saida = new Array<string>(s.length);
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 128) {
      saida[i] = c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : s[i];
      continue;
    }
    let n = letraNormalizada.get(s[i]);
    if (n === undefined) {
      const x = s[i].normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
      n = x.length === 1 ? x : s[i];
      letraNormalizada.set(s[i], n);
    }
    saida[i] = n;
  }
  return saida.join("");
}

const MAX_RESULTADOS_BUSCA = 5;
const TRECHOS_POR_ARQUIVO = 3;
const RAIO_DO_TRECHO = 220;

export interface ResultadoDaBusca {
  titulo: string;
  descricao: string;
  trechos: string[];
}

/** Um trecho em volta da posição, cortado em limite de palavra. */
function trechoEm(texto: string, inicio: number, fim: number): { de: number; ate: number; texto: string } {
  let de = Math.max(0, inicio - RAIO_DO_TRECHO);
  let ate = Math.min(texto.length, fim + RAIO_DO_TRECHO);
  if (de > 0) {
    const espaco = texto.indexOf(" ", de);
    if (espaco >= 0 && espaco < inicio) de = espaco + 1;
  }
  if (ate < texto.length) {
    const espaco = texto.lastIndexOf(" ", ate);
    if (espaco > fim) ate = espaco;
  }
  const miolo = texto.slice(de, ate).replace(/\s+/g, " ").trim();
  return { de, ate, texto: `${de > 0 ? "…" : ""}${miolo}${ate < texto.length ? "…" : ""}` };
}

/**
 * Procura os termos nos arquivos: entram os que têm TODOS os termos (no título,
 * na descrição ou no texto), do mais pertinente para o menos, com alguns
 * trechos do texto em volta do que foi achado. Termos de uma letra não contam.
 */
export function buscarNoConhecimento<T extends Pick<ArquivoDeConhecimento, "titulo" | "descricao" | "conteudo">>(
  arquivos: T[],
  busca: string,
  /** Campos a mais em cada resultado (os documentos levam o código, para a assistente abri-los). */
  extra?: (a: T) => Record<string, string>,
): { total: number; arquivos: (ResultadoDaBusca & Record<string, unknown>)[] } {
  const termos = [...new Set(normalizar(busca).split(/[\s,;.]+/).filter((t) => t.length >= 2))];
  if (termos.length === 0) return { total: 0, arquivos: [] };

  const achados = arquivos
    .map((a) => {
      const t = normalizar(a.titulo);
      const d = normalizar(a.descricao);
      const c = normalizarPosicao(a.conteudo);
      if (!termos.every((termo) => t.includes(termo) || d.includes(termo) || c.includes(termo))) return null;
      let pontos = 0;
      for (const termo of termos) {
        if (t.includes(termo)) pontos += 10;
        if (d.includes(termo)) pontos += 5;
        pontos += Math.min(c.split(termo).length - 1, 10);
      }
      // Os trechos: a primeira ocorrência de cada termo, sem repetir pedaço do texto.
      const trechos: { de: number; ate: number; texto: string }[] = [];
      for (const termo of termos) {
        let pos = c.indexOf(termo);
        while (pos >= 0 && trechos.length < TRECHOS_POR_ARQUIVO) {
          const p = pos;
          if (!trechos.some((x) => p >= x.de && p < x.ate)) {
            trechos.push(trechoEm(a.conteudo, p, p + termo.length));
            break;
          }
          pos = c.indexOf(termo, pos + termo.length);
        }
      }
      return { a, pontos, trechos: trechos.sort((x, y) => x.de - y.de).map((x) => x.texto) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((x, y) => y.pontos - x.pontos || x.a.titulo.localeCompare(y.a.titulo, "pt-BR"));

  return {
    total: achados.length,
    arquivos: achados.slice(0, MAX_RESULTADOS_BUSCA).map((x) => ({ ...extra?.(x.a), titulo: x.a.titulo, descricao: x.a.descricao, trechos: x.trechos })),
  };
}

/** Uma linha de Markdown sem a marcação (para virar descrição). */
function semMarcacao(linha: string): string {
  return linha
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~]+/g, "")
    .replace(/^>\s*/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cortarEmPalavra(s: string, max: number): string {
  if (s.length <= max) return s;
  const corte = s.slice(0, max - 1);
  const espaco = corte.lastIndexOf(" ");
  return `${(espaco > max / 2 ? corte.slice(0, espaco) : corte).replace(/[\s,;:.-]+$/, "")}…`;
}

/**
 * O que a tela preenche quando a pessoa carrega um arquivo: o título vem do
 * cabeçalho do arquivo (`title:` ou `titulo:` no bloco `---` do início) ou do
 * primeiro título `#`, ou do nome do arquivo; a descrição, do mesmo bloco ou do
 * primeiro parágrafo. São só sugestões: a pessoa confere antes de gravar.
 */
export function sugestaoDoArquivo(nomeArquivo: string, texto: string): { titulo: string; descricao: string; conteudo: string } {
  let conteudo = limparConteudo(texto);
  let titulo = "";
  let descricao = "";

  const cabecalho = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(conteudo);
  if (cabecalho) {
    const campos = new Map<string, string>();
    for (const linha of cabecalho[1].split("\n")) {
      const m = /^([A-Za-zÀ-ÿ_]+)\s*:\s*(.*)$/.exec(linha.trim());
      if (m) campos.set(normalizar(m[1]), m[2].replace(/^["']|["']$/g, "").trim());
    }
    const t = campos.get("title") ?? campos.get("titulo") ?? campos.get("name") ?? campos.get("nome");
    const d = campos.get("description") ?? campos.get("descricao");
    if (t || d) {
      titulo = t ?? "";
      descricao = d ?? "";
      conteudo = conteudo.slice(cabecalho[0].length).replace(/^\n+/, "");
    }
  }

  const linhas = conteudo.split("\n");
  if (!titulo) {
    const h1 = linhas.find((l) => /^#\s+\S/.test(l));
    titulo = h1 ? semMarcacao(h1.replace(/^#\s+/, "")) : nomeArquivo.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  }
  if (!descricao) {
    let emCodigo = false;
    for (const l of linhas) {
      if (/^\s*(```|~~~)/.test(l)) emCodigo = !emCodigo;
      if (emCodigo || !l.trim() || /^\s*(#|[-*+]\s|\d+[.)]\s|\||---|___|\*\*\*|<)/.test(l)) continue;
      descricao = semMarcacao(l);
      if (descricao) break;
    }
  }
  return {
    titulo: cortarEmPalavra(titulo, MAX_TITULO_CONHECIMENTO),
    descricao: cortarEmPalavra(descricao, MAX_DESCRICAO_CONHECIMENTO),
    conteudo,
  };
}

/** O nome do arquivo para baixar: o título, sem o que o Windows não aceita. */
export function nomeParaBaixar(tituloDoArquivo: string): string {
  const base = tituloDoArquivo.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "conhecimento";
  return `${base}.md`;
}
