import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { parseBR, parseFatorBR } from "@/lib/format";

/**
 * Número digitado nos configuradores de proposta.
 *
 * Cada configurador tinha a sua cópia de `parseBR`, e todas liam o ponto como
 * decimal quando não havia vírgula: "21.058" virava 21,058. Os próprios
 * exemplos dos campos pedem esse formato (QGBT "Ex.: 21.058", SPDA
 * "Ex.: 3.790"), então quem seguia o exemplo orçava mil vezes menos: no SPDA,
 * área "1.200" saía como 1,2 m².
 *
 * O ponto continua decimal onde ele só pode ser decimal ("7.4", "0.92") e em
 * fator (markup "1.588"), que é lido à parte.
 */

const nf = (v: number) => v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

describe("parseBR: quantia digitada (R$, m², kW, kVA, quantidade)", () => {
  it.each([
    ["21.058", 21_058], // QGBT, custo por quadro
    ["55.000", 55_000], // Execução de subestação, materiais
    ["6.000", 6_000],
    ["12.000", 12_000],
    ["3.790", 3_790], // SPDA, área de cobertura
    ["1.200", 1_200],
    ["1.234.567", 1_234_567],
    ["-1.200", -1_200],
  ])("ponto de milhar sem vírgula: %s → %d", (txt, esperado) => {
    expect(parseBR(txt)).toBe(esperado);
  });

  it.each([
    ["1.234,56", 1_234.56],
    ["21.870,00", 21_870],
    ["1.234.567,8", 1_234_567.8],
    ["1234,5", 1_234.5],
    ["0,92", 0.92],
    ["7,4", 7.4],
  ])("com vírgula, ela é o decimal: %s → %d", (txt, esperado) => {
    expect(parseBR(txt)).toBe(esperado);
  });

  it.each([
    ["7.4", 7.4], // potência do carregador, como vem da lista
    ["2.2", 2.2],
    ["0.92", 0.92], // fator de potência
    ["0.6", 0.6],
    ["0.125", 0.125], // zero à esquerda não abre grupo de milhar
    ["0.920", 0.92],
    ["12.5", 12.5],
    ["1.20", 1.2], // grupo de 2 dígitos não é milhar
    ["1.2345", 1.2345], // nem de 4
    ["1234.5", 1_234.5],
    ["1234.567", 1_234.567], // 4 dígitos antes do ponto não é forma de milhar
  ])("ponto decimal legítimo continua decimal: %s → %d", (txt, esperado) => {
    expect(parseBR(txt)).toBe(esperado);
  });

  it("sem separador, como os padrões da tela (\"1630\", \"2500\")", () => {
    expect(parseBR("1630")).toBe(1_630);
    expect(parseBR("2500")).toBe(2_500);
    expect(parseBR("  900 ")).toBe(900);
  });

  it("lê de volta o que a própria tela escreve (sugerido em pt-BR)", () => {
    for (const v of [0, 3.6, 850, 21_058, 21_870, 1_234_567.89]) {
      expect(parseBR(nf(v))).toBe(v);
    }
  });

  it("vazio vale 0; o que não é número vale NaN, como antes", () => {
    expect(parseBR("")).toBe(0);
    expect(parseBR("   ")).toBe(0);
    expect(parseBR(undefined as unknown as string)).toBe(0);
    expect(parseBR("abc")).toBeNaN();
    expect(parseBR("12.34.567")).toBeNaN();
  });
});

describe("parseFatorBR: fator e multiplicador (markup, FP, FD)", () => {
  it("sem vírgula, o ponto é sempre decimal", () => {
    expect(parseFatorBR("1.588")).toBe(1.588); // markup como a tela mostra, com ponto
    expect(parseFatorBR("1.000")).toBe(1);
    expect(parseFatorBR("0.92")).toBe(0.92);
  });

  it("com vírgula, como na quantia", () => {
    expect(parseFatorBR("1,588")).toBe(1.588);
    expect(parseFatorBR("0,6")).toBe(0.6);
  });

  it("vazio vale 0; o que não é número vale NaN", () => {
    expect(parseFatorBR("")).toBe(0);
    expect(parseFatorBR("x")).toBeNaN();
  });
});

/**
 * A causa foi a cópia: dez configuradores com a mesma função escrita à mão.
 * Configurador novo que trouxer a leitura antiga de novo nasce reprovado.
 */
describe("configuradores leem número pela função compartilhada", () => {
  const arquivos = [
    ...globSync("src/components/**/*Configurator.tsx"),
    "src/components/servicos-simples-configs.ts",
  ].map((f) => f.replace(/\\/g, "/"));

  it("a varredura acha os configuradores (não passa por vazio)", () => {
    expect(arquivos.length).toBeGreaterThanOrEqual(10);
  });

  it.each(arquivos)("%s não tem cópia própria da leitura", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    expect(src).not.toMatch(/(const|function)\s+parseBR\b/);
    expect(src).not.toContain('t.includes(",") ? Number(');
  });
});
