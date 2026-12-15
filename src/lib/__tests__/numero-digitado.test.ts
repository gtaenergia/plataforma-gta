import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import {
  lerParametro,
  parseBR,
  parseBRComTeto,
  parseBRObrigatorio,
  parseFatorBR,
  parseFatorBRObrigatorio,
  parseFatorNumber,
  parseNumber,
} from "@/lib/format";
import { lerDinheiro } from "@/lib/financeiro/formato";
import { montarFormaPagamento } from "@/lib/condicoes-pagamento";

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

/* ------------------------------------------------------------------------ */
/* Telas que ficaram de fora da correção dos configuradores.                 */
/* ------------------------------------------------------------------------ */

describe("parseBRObrigatorio e parseFatorBRObrigatorio: campo em branco é erro", () => {
  it("vazio, só espaço ou só \"R$\" valem NaN, e não 0", () => {
    for (const t of ["", "   ", "R$", "R$ "]) expect(parseBRObrigatorio(t), JSON.stringify(t)).toBeNaN();
    expect(parseFatorBRObrigatorio("")).toBeNaN();
    expect(parseFatorBRObrigatorio("  ")).toBeNaN();
  });

  it("quantia lê o ponto de milhar e aceita \"R$\" na frente (editor de preços)", () => {
    expect(parseBRObrigatorio("1.200")).toBe(1_200);
    expect(parseBRObrigatorio("R$ 1.200")).toBe(1_200);
    expect(parseBRObrigatorio("R$ 1.234,56")).toBe(1_234.56);
    expect(parseBRObrigatorio("78.90")).toBe(78.9);
    expect(parseBRObrigatorio("0.125")).toBe(0.125);
    expect(parseBRObrigatorio("0")).toBe(0);
    expect(parseBRObrigatorio("abc")).toBeNaN();
  });

  it("fator mantém o ponto decimal", () => {
    expect(parseFatorBRObrigatorio("1.588")).toBe(1.588);
    expect(parseFatorBRObrigatorio("1,7")).toBe(1.7);
  });
});

describe("lerParametro: telas de parâmetros do admin", () => {
  it.each([
    ["2.500", 2_500], // piso do Projeto BT
    ["1.650", 1_650], // SPDA, R$ por bloco
    ["1.200,50", 1_200.5],
    ["3", 3],
    ["0.35", 0.35], // material CA por Wp
  ])("quantia (R$, horas): %s → %d", (txt, esperado) => {
    expect(lerParametro(txt, "quantia")).toBe(esperado);
  });

  it.each([
    ["1.588", 1.588], // Fator K como a tela de configurador mostra
    ["1.889", 1.889], // Rede MT, fator K do projeto
    ["1.000", 1],
    ["1,55", 1.55],
    ["1.4", 1.4], // multiplicador industrial
  ])("Fator K e multiplicador: %s → %d", (txt, esperado) => {
    expect(lerParametro(txt, "fator")).toBe(esperado);
  });

  it.each([
    ["7,01", 7.01],
    ["7.01", 7.01],
    ["12.500", 12.5], // nunca 12.500 %
    ["0.5", 0.5],
    ["15", 15],
  ])("percentual: %s → %d", (txt, esperado) => {
    expect(lerParametro(txt, "pct")).toBe(esperado);
  });

  it("contagem lê como quantia", () => {
    expect(lerParametro("2", "int")).toBe(2);
  });

  it("campo em branco é inválido em qualquer tipo", () => {
    for (const tipo of ["quantia", "int", "fator", "pct"] as const) expect(lerParametro("", tipo), tipo).toBeNaN();
  });
});

describe("parseBRComTeto: campo numérico da engenharia", () => {
  it("sem teto, ou com teto de 1000 para cima, lê o ponto de milhar", () => {
    expect(parseBRComTeto("1.500")).toBe(1_500); // potência em W
    expect(parseBRComTeto("2.500")).toBe(2_500); // comprimento em m
    expect(parseBRComTeto("8.760", 8_760)).toBe(8_760); // horas por ano
    expect(parseBRComTeto("0.92")).toBe(0.92);
  });

  it("com teto abaixo de 1000, o ponto só pode ser decimal", () => {
    expect(parseBRComTeto("1.050", 1.5)).toBe(1.05); // k1, e não 1050 cortado para 1,5
    expect(parseBRComTeto("0.920", 1)).toBe(0.92); // cos φ
    expect(parseBRComTeto("1.000", 1)).toBe(1);
    expect(parseBRComTeto("87.500", 100)).toBe(87.5); // fator de demanda em %
  });

  it("com vírgula, como em qualquer leitura", () => {
    expect(parseBRComTeto("1.234,5")).toBe(1_234.5);
    expect(parseBRComTeto("0,92", 1)).toBe(0.92);
  });
});

describe("parseNumber e parseFatorNumber: leitura no servidor", () => {
  it("quantia: ponto de milhar só na forma de milhar", () => {
    expect(parseNumber("21.058")).toBe(21_058);
    expect(parseNumber("R$ 1.234,56")).toBe(1_234.56);
    expect(parseNumber("R$ 32.700,00")).toBe(32_700);
    expect(parseNumber("0.125")).toBe(0.125); // antes: 125
    expect(parseNumber("0.920")).toBe(0.92); // antes: 920
    expect(parseNumber("1234.567")).toBe(1_234.567); // antes: 1234567
    expect(parseNumber("7.4")).toBe(7.4);
  });

  it("number passa direto; vazio e inválido valem 0", () => {
    expect(parseNumber(1_234.5)).toBe(1_234.5);
    expect(parseNumber(null)).toBe(0);
    expect(parseNumber(undefined)).toBe(0);
    expect(parseNumber("")).toBe(0);
    expect(parseNumber("abc")).toBe(0);
  });

  it("fator, percentual e tarifa: o ponto é decimal", () => {
    expect(parseFatorNumber("0.925")).toBe(0.925); // tarifa R$/kWh; parseNumber antigo dava 925
    expect(parseFatorNumber("1.140")).toBe(1.14);
    expect(parseFatorNumber("33.333")).toBe(33.333); // parcela em %
    expect(parseFatorNumber("12,5")).toBe(12.5);
    expect(parseFatorNumber(0.5)).toBe(0.5);
    expect(parseFatorNumber("x")).toBe(0);
    expect(parseFatorNumber(undefined)).toBe(0);
  });
});

describe("lerDinheiro: Financeiro (lançamentos, bens e saldo)", () => {
  it("o que o comentário sempre prometeu: \"R$ 2.000\" é dois mil", () => {
    expect(lerDinheiro("R$ 2.000")).toBe(2_000); // antes: 2
    expect(lerDinheiro("2.000")).toBe(2_000);
    expect(lerDinheiro("1.500,00")).toBe(1_500);
    expect(lerDinheiro("1500")).toBe(1_500);
    expect(lerDinheiro("1500.5")).toBe(1_500.5);
    expect(lerDinheiro("10.50")).toBe(10.5); // grupo de 2 dígitos é centavo
    expect(lerDinheiro("0.125")).toBe(0.13);
  });

  it("saldo do banco aceita negativo, com hífen ou com o sinal de menos", () => {
    expect(lerDinheiro("-7.068,80", true)).toBe(-7_068.8);
    expect(lerDinheiro("−7.068,80", true)).toBe(-7_068.8);
    expect(lerDinheiro("-7.068", true)).toBe(-7_068); // antes: -7,07
    expect(lerDinheiro("7.068", true)).toBe(7_068);
    expect(lerDinheiro("0", true)).toBe(0);
  });

  it("vazio, só o sinal, inválido e (sem aceitaNegativo) zero ou negativo valem NaN", () => {
    for (const t of ["", "  ", "-", "R$", "abc", "0", "-5"]) expect(lerDinheiro(t), JSON.stringify(t)).toBeNaN();
    expect(lerDinheiro("", true)).toBeNaN();
    expect(lerDinheiro("-", true)).toBeNaN();
  });
});

describe("condições de pagamento: percentual da parcela", () => {
  it("\"33.333\" % é a terça parte, e não 33.333 %", () => {
    const txt = montarFormaPagamento({ modo: "parcelas", parcelas: [{ pct: "33.333", texto: "na entrada" }] }, 30_000);
    expect(txt).toBe("33.333% (R$ 9.999,90) na entrada.");
  });

  it("vírgula e número inteiro seguem como antes", () => {
    const txt = montarFormaPagamento(
      { modo: "parcelas", parcelas: [{ pct: "50", texto: "na contratação" }, { pct: "12,5", texto: "na entrega" }] },
      10_000,
    );
    expect(txt).toBe("50% (R$ 5.000,00) na contratação e 12,5% (R$ 1.250,00) na entrega.");
  });
});

/**
 * Fora dos configuradores, a mesma leitura estava copiada à mão em outras
 * telas (parâmetros do admin, preços, financeiro, engenharia, mão de obra,
 * capacidade), cada cópia com um defeito: "1.200" virava 1,2, "1.234,5" virava
 * 0, "R$ 2.000" virava 2. A leitura de número digitado mora só em lib/format.
 * Tela nova que trouxer uma cópia nasce reprovada.
 */
describe("nenhum arquivo lê número digitado à mão", () => {
  const arquivos = [...globSync("src/**/*.ts"), ...globSync("src/**/*.tsx")]
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => f !== "src/lib/format.ts" && !f.includes("/__tests__/"));

  it("a varredura acha o código-fonte (não passa por vazio)", () => {
    expect(arquivos.length).toBeGreaterThan(300);
    expect(arquivos).toContain("src/components/precos/PrecosEditor.tsx");
  });

  const COPIAS: [string, RegExp][] = [
    ['troca de vírgula por ponto: .replace(",", ".")', /\.replace\(\s*["'],["']\s*,\s*["']\.["']\s*\)/],
    ['troca de vírgula por ponto: .replace(/,/g, ".")', /\.replace\(\s*\/,\/g?\s*,\s*["']\.["']\s*\)/],
    ["função própria de leitura", /(const|function)\s+(parseBR|parseDec|parseNumero|parseNum)\b/],
  ];

  it("só lib/format troca vírgula por ponto", () => {
    const achados = arquivos.flatMap((f) => {
      const src = readFileSync(f, "utf8");
      return COPIAS.filter(([, re]) => re.test(src)).map(([nome]) => `${f}: ${nome}`);
    });
    expect(achados).toEqual([]);
  });
});

/**
 * Nas telas de parâmetros, a classificação do campo decide o preço: Fator K
 * lido como quantia faz "1.588" virar 1588. Cada campo declara o tipo, e o
 * rótulo tem de concordar com ele.
 */
describe("parâmetros do admin: cada campo declara se é fator, percentual ou quantia", () => {
  const forms = globSync("src/components/**/*ParamsForm.tsx").map((f) => f.replace(/\\/g, "/"));

  it("a varredura acha os oito formulários", () => {
    expect(forms.length).toBeGreaterThanOrEqual(8);
  });

  it.each(forms)("%s", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    expect(src).toContain("lerParametro(");
    const campos = [...src.matchAll(/\{\s*key:\s*"(\w+)",\s*label:\s*"([^"]*)"([^}]*)\}/g)];
    expect(campos.length).toBeGreaterThan(0);
    for (const [, key, label, resto] of campos) {
      const kind = /kind:\s*"(\w+)"/.exec(resto)?.[1] ?? "quantia";
      const onde = `${key} ("${label}")`;
      if (/fator|multiplicador|markup/i.test(label)) expect(kind, onde).toBe("fator");
      else if (/%/.test(label)) expect(kind, onde).toBe("pct");
      else expect(["quantia", "int"], onde).toContain(kind);
    }
  });
});
