import { formatBRL, parseFatorNumber } from "@/lib/format";

/**
 * As condições de pagamento de uma proposta: o estado que a seção
 * "Condições de pagamento" edita (guardado em `dados.cond`) e o texto que vai
 * para o {formaPagamento} do .docx.
 *
 * Mora fora do componente porque o servidor também monta esse texto (a prévia
 * da proposta com IA).
 */

/** `pct` é o percentual digitado: o ponto é decimal ("33.333" é 33,333 %). */
export type Parcela = { pct: string; texto: string };
export type CondPag = { modo: "parcelas" | "combinar"; parcelas: Parcela[] };

export const COND_PADRAO: CondPag = {
  modo: "parcelas",
  parcelas: [
    { pct: "50", texto: "na contratação" },
    { pct: "50", texto: "na entrega" },
  ],
};

function juntarPt(itens: string[]): string {
  if (itens.length <= 1) return itens[0] ?? "";
  return itens.slice(0, -1).join(", ") + " e " + itens[itens.length - 1];
}

/** Texto da forma de pagamento para o .docx (com o R$ de cada parcela). */
export function montarFormaPagamento(cond: CondPag | undefined, total: number): string {
  if (!cond || cond.modo === "combinar") return "A combinar";
  const linhas = cond.parcelas
    .filter((p) => parseFatorNumber(p.pct) > 0 || p.texto.trim())
    .map((p) => `${String(p.pct).trim()}% (${formatBRL((parseFatorNumber(p.pct) / 100) * total)}) ${p.texto.trim()}`.replace(/\s+/g, " ").trim());
  return linhas.length ? juntarPt(linhas) + "." : "A combinar";
}
