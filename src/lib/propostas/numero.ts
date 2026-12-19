import { seqNoFormato } from "./formato-dos-campos";

/**
 * As regras puras do número da proposta (sem armazenamento), para o
 * armazenamento das propostas usar sem importar o contador. A reserva fica em
 * ./numeracao.ts.
 */

export interface Numero {
  ano: number;
  seq: number;
}

/** O ano no fuso de Goiânia: 31/12 às 22h ainda é o ano velho (em UTC já seria o novo). */
export const anoDe = (d: Date = new Date()) =>
  Number(new Intl.DateTimeFormat("en", { timeZone: "America/Sao_Paulo", year: "numeric" }).format(d));

/** O número gravado nos dados da proposta, se houver. O ano falta nas propostas de antes desta regra. */
export function numeroDosDados(dados: Record<string, unknown> | undefined): { seq: number; ano?: number } | null {
  const seq = Number(dados?.referenciaSeq);
  if (!Number.isInteger(seq) || seq < 1) return null;
  const ano = Number(dados?.referenciaAno);
  return Number.isInteger(ano) && ano >= 2000 ? { seq, ano } : { seq };
}

/**
 * O número que a proposta já tem. Com o ano gravado, é o da contagem única.
 * Sem ele (proposta de antes de 19/12/2026), vale o que está impresso na
 * referência, número e ano: é o que o cliente pode ter recebido, e o número
 * dos dados pode ser só o padrão da tela (rascunho do CRM salvo uma vez com 1).
 * Sem referência no padrão, o número dos dados, com o ano de criação.
 */
export function numeroDaProposta(p: { referencia?: string; dados?: Record<string, unknown>; criadoEm?: string }): Numero | null {
  const n = numeroDosDados(p.dados);
  if (n?.ano) return { seq: n.seq, ano: n.ano };
  const m = /^GTA-(\d{4})-.+-(\d{1,6})$/.exec(p.referencia?.trim() ?? "");
  if (m && Number(m[2]) > 0) return { ano: Number(m[1]), seq: Number(m[2]) };
  if (n) return { seq: n.seq, ano: anoDe(p.criadoEm ? new Date(p.criadoEm) : new Date()) };
  return null;
}

/** Os dados com o número reservado, no formato que a tela do serviço lê. */
export function comNumero(serviceKey: string, dados: Record<string, unknown>, n: Numero): Record<string, unknown> {
  return { ...dados, referenciaSeq: seqNoFormato(serviceKey, n.seq), referenciaAno: n.ano };
}
