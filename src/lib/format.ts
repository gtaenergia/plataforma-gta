/**
 * Helpers de formatação: moeda, datas, código de referência, número por extenso.
 * Sem dependências de framework — usável no servidor.
 */

import extenso from "extenso";

const MESES_PT = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/**
 * Quantia que chega ao servidor como number ou como texto pt-BR
 * ("R$ 1.234,56", "21.058", "0.125"). Number passa direto; texto é lido por
 * `parseBR`, sem "R$" e sem espaços. Vazio ou inválido vale 0.
 *
 * Antes, todo ponto seguido de três dígitos era milhar: "0.125" virava 125 e
 * a tarifa "0.925" R$/kWh virava 925.
 */
export function parseNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (value == null) return 0;
  const n = parseBR(String(value).replace(/[R$\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/**
 * Como `parseNumber`, para fator, percentual ou tarifa (número pequeno): sem
 * vírgula, o ponto é sempre decimal, então a parcela "33.333" % é 33,333 e a
 * tarifa "1.140" R$/kWh é 1,14. Lido por `parseFatorBR`.
 */
export function parseFatorNumber(value: unknown): number {
  if (typeof value === "number") return value;
  if (value == null) return 0;
  const n = parseFatorBR(String(value).replace(/[R$\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

/** Forma de milhar sem vírgula: 1 a 3 dígitos, sem zero à esquerda, e grupos de 3 ("21.058", "1.234.567"). */
const MILHAR_SEM_VIRGULA = /^[-+]?[1-9]\d{0,2}(\.\d{3})+$/;

/**
 * Quantia digitada num campo da tela (R$, m², kW, kVA, quantidade), no jeito
 * brasileiro. Vazio vale 0; o que não é número vale NaN.
 *
 * - Com vírgula, ela é o decimal e todo ponto é milhar: "1.234,56" → 1234,56.
 * - Sem vírgula, o ponto é milhar quando o número tem a forma de milhar:
 *   "21.058" → 21058, "1.200" → 1200, "1.234.567" → 1234567.
 * - Fora disso, o ponto é decimal: "7.4", "0.92", "0.125", "1234.5".
 *
 * Fator e multiplicador (Fator K, markup, fator de potência) são lidos por
 * `parseFatorBR`: lá "1.588" é 1,588, e não 1588.
 */
export function parseBR(s: string): number {
  const t = String(s ?? "").trim();
  if (!t) return 0;
  if (t.includes(",")) return Number(t.replace(/\./g, "").replace(",", "."));
  if (MILHAR_SEM_VIRGULA.test(t)) return Number(t.replace(/\./g, ""));
  return Number(t);
}

/**
 * Fator ou multiplicador digitado (Fator K, markup, fator de potência ou de
 * demanda). É número pequeno, então sem vírgula o ponto é sempre decimal:
 * "1.588" → 1,588. Com vírgula, como em `parseBR`. Vazio vale 0; o que não é
 * número vale NaN.
 */
export function parseFatorBR(s: string): number {
  const t = String(s ?? "").trim();
  if (!t) return 0;
  return Number(t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t);
}

/**
 * Quantia de campo obrigatório: lida como em `parseBR`, mas vazio vale NaN, e
 * não 0, para a tela acusar o campo em branco. Aceita "R$" na frente.
 */
export function parseBRObrigatorio(s: string): number {
  const t = String(s ?? "").trim().replace(/^R\$\s*/i, "");
  return t ? parseBR(t) : NaN;
}

/** Fator ou percentual de campo obrigatório: lido como em `parseFatorBR`, mas vazio vale NaN. */
export function parseFatorBRObrigatorio(s: string): number {
  const t = String(s ?? "").trim();
  return t ? parseFatorBR(t) : NaN;
}

/**
 * Parâmetro de preço digitado nas telas de parâmetros do admin. Fator K,
 * multiplicador e percentual são números pequenos: o ponto é decimal ("1.588"
 * é 1,588; "12.500" % é 12,5 %). Quantia (R$, horas) e contagem leem o ponto
 * de milhar ("2.500" é 2500). Campo vazio vale NaN, para a tela acusar.
 */
export function lerParametro(texto: string, tipo: "quantia" | "int" | "fator" | "pct"): number {
  return tipo === "fator" || tipo === "pct" ? parseFatorBRObrigatorio(texto) : parseBRObrigatorio(texto);
}

/**
 * Número de campo com teto (`max`). Se o teto é menor que 1000, nenhum valor
 * aceito tem a forma de milhar, então o ponto só pode ser decimal: num campo
 * de 0 a 1,5, "1.050" é 1,05, e não 1050 cortado para 1,5. Sem teto, ou com
 * teto de 1000 para cima, vale a leitura de quantia ("1.500" W é 1500).
 */
export function parseBRComTeto(s: string, max?: number): number {
  return max != null && max < 1000 ? parseFatorBR(s) : parseBR(s);
}

/** Formata number como moeda pt-BR sem o símbolo (ex.: 18510.74 -> "18.510,74"). */
export function formatMoney(value: number): string {
  return value.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/** Formata number como moeda pt-BR com "R$ " (ex.: "R$ 18.510,74"). */
export function formatBRL(value: number): string {
  return "R$ " + formatMoney(value);
}

/** Formata number pt-BR com casas decimais configuráveis (ex.: 7.56 -> "7,56"). */
export function formatDecimal(value: number, decimals = 2): string {
  return value.toLocaleString("pt-BR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

/**
 * Valor monetário por extenso (ex.: 18510.74 ->
 * "dezoito mil, quinhentos e dez reais e setenta e quatro centavos").
 */
export function moneyToWords(value: number): string {
  try {
    // extenso espera o número em formato pt-BR (vírgula decimal, sem ponto de milhar)
    const ptbr = value.toFixed(2).replace(".", ",");
    const out = extenso(ptbr, { mode: "currency", currency: { type: "BRL" } });
    // Aproxima o estilo dos documentos GTA: vírgula após os grupos de escala
    // (ex.: "dezoito mil quinhentos" -> "dezoito mil, quinhentos").
    return out.replace(/\b(mil|milhão|milhões|bilhão|bilhões) (?!reais\b|e )/g, "$1, ");
  } catch {
    return "";
  }
}

/** Número cardinal por extenso (ex.: 30 -> "trinta"). */
export function numberToWords(n: number): string {
  try {
    return extenso(String(n));
  } catch {
    return "";
  }
}

/** Primeira letra maiúscula. */
export function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Data por extenso no padrão "Goiânia, 01 de julho de 2026". */
export function formatDateLong(date: Date, cidade = "Goiânia"): string {
  const dia = String(date.getDate()).padStart(2, "0");
  const mes = MESES_PT[date.getMonth()];
  const ano = date.getFullYear();
  return `${cidade}, ${dia} de ${mes} de ${ano}`;
}

/** Data curta "21 de julho de 2026". */
export function formatDateShort(date: Date): string {
  const dia = String(date.getDate()).padStart(2, "0");
  const mes = MESES_PT[date.getMonth()];
  const ano = date.getFullYear();
  return `${dia} de ${mes} de ${ano}`;
}

/** Soma dias corridos a uma data. */
export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/**
 * Gera o "slug" do cliente para o código de referência: sem acentos, maiúsculas,
 * apenas letras/números, junto (ex.: "Maria Selma" -> "MARIASELMA").
 */
export function clientSlug(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * Monta o código de referência GTA-<ano>-<CLIENTE>-<PREFIXO>-<NNN>.
 * Ex.: GTA-2026-MARIASELMA-SOLAR-003
 */
export function buildReference(
  prefix: string,
  clientName: string,
  seq: number,
  year: number,
): string {
  const nnn = String(seq).padStart(3, "0");
  return `GTA-${year}-${clientSlug(clientName)}-${prefix}-${nnn}`;
}

/**
 * Texto escrito por alguém, pronto para uma célula de CSV. Excel e Sheets leem
 * como FÓRMULA o que começa com `=`, `+`, `-` ou `@`: uma descrição assim viraria
 * link ou conta na planilha de quem exporta. O apóstrofo a mantém como texto.
 */
export function textoDePlanilha(v: unknown): string {
  const s = String(v ?? "");
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}
