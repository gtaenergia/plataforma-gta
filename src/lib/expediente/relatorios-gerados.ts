import { z } from "zod";
import type { RelatorioSemana } from "./relatorio";
import { segundaDe } from "./regras";
import { ehYmdReal, type Ymd } from "./types";

/**
 * Os relatórios da semana já gerados: cada PDF exportado fica guardado, para a
 * aba Relatórios listar e baixar de novo.
 *
 * O que se guarda é o MODELO do relatório (`RelatorioSemana`: só dados e textos
 * prontos), e não o arquivo. Ele é montado no navegador — as contas seguem o
 * relógio de quem gera, como as telas — e é a fotografia daquele instante: o
 * PDF baixado depois é redesenhado dela, e não refeito com os dados de agora.
 * Assim não há arquivo para armazenar, e o relatório de segunda-feira continua
 * dizendo o que a semana dizia na segunda-feira.
 */

export type EscopoRelatorio = "equipe" | "pessoa";

/** O que a lista mostra — sem o modelo, que só desce quando alguém baixa. */
export interface RelatorioGerado {
  id: string;
  /** A segunda-feira da semana. */
  semana: Ymd;
  escopo: EscopoRelatorio;
  /** De quem é o relatório da pessoa; "" no da equipe. */
  pessoaEmail: string;
  /** "Semana de 14/12 a 20/12/2026". */
  titulo: string;
  /** "Toda a equipe" ou o nome da pessoa. */
  alvo: string;
  /** "14/12/2026 às 17:20" — o instante que o relatório retrata. */
  situacaoEm: string;
  /** Nome do arquivo, sem extensão. */
  arquivo: string;
  geradoPor: string;
  geradoPorNome: string;
  geradoEm: string;
}

export interface RelatorioGeradoCompleto extends RelatorioGerado {
  relatorio: RelatorioSemana;
}

/** O modelo passa de 100 kB numa equipe grande; acima disto não é um relatório da semana. */
export const TAMANHO_MAXIMO_RELATORIO = 1_500_000;

const objeto = z.record(z.string(), z.unknown());

/**
 * Só a casca do modelo é conferida: o resto é texto que o PDF apenas desenha, e
 * amarrar cada campo aqui faria um relatório antigo deixar de abrir a cada
 * mudança no desenho.
 */
const relatorioSchema = z
  .object({
    arquivo: z.string().trim().min(1).max(300),
    titulo: z.string().trim().min(1).max(200),
    escopo: z.string().trim().max(200),
    situacaoEm: z.string().trim().max(60),
    equipe: objeto.nullable(),
    pessoas: z.array(objeto).max(300),
  })
  .passthrough();

export const criarRelatorioSchema = z.object({
  semana: z.string().refine((s) => ehYmdReal(s) && segundaDe(s) === s, "A semana começa numa segunda-feira"),
  escopo: z.enum(["equipe", "pessoa"]),
  pessoaEmail: z.string().trim().max(200).optional(),
  relatorio: relatorioSchema,
});

const mesmoEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Mesma régua do Expediente: o relatório da própria pessoa, sempre; o da equipe
 * e o de outra pessoa, só com `tracker.ver_equipe`.
 */
export function podeVerRelatorio(
  r: Pick<RelatorioGerado, "escopo" | "pessoaEmail">,
  quem: { email: string; podeVerEquipe: boolean },
): boolean {
  return quem.podeVerEquipe || (r.escopo === "pessoa" && mesmoEmail(r.pessoaEmail, quem.email));
}

/** Exclui quem gerou, ou um administrador. */
export function podeExcluirRelatorio(r: Pick<RelatorioGerado, "geradoPor">, quem: { email: string; admin: boolean }): boolean {
  return quem.admin || mesmoEmail(r.geradoPor, quem.email);
}
