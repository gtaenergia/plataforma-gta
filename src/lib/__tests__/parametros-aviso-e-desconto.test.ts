import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { lerDesconto, totalDoItem, type ProdutoNegociado } from "@/lib/crm/types";

/**
 * Detalhes que sobraram da correção do ponto de milhar (15/12/2026).
 *
 * - Desconto de item no CRM: em % o ponto é decimal; em R$ é milhar.
 * - Telas de parâmetros de preço: o aviso de alteração não salva tem de valer
 *   para todo campo e para "Restaurar padrões", e só pode sumir depois que o
 *   servidor confirmou o salvamento.
 */

describe("desconto digitado num item do CRM", () => {
  it("em %, o ponto é decimal", () => {
    expect(lerDesconto("12.500", "percentual")).toBe(12.5);
    expect(lerDesconto("12,5", "percentual")).toBe(12.5);
    expect(lerDesconto("10", "percentual")).toBe(10);
  });

  it("em R$, o ponto de milhar continua valendo", () => {
    expect(lerDesconto("1.200", "valor")).toBe(1200);
    expect(lerDesconto("R$ 1.234,50", "valor")).toBe(1234.5);
    expect(lerDesconto("", "valor")).toBe(0);
  });

  it("12.500 % de desconto sobre R$ 1.000 deixa R$ 875", () => {
    const item = { preco: 1000, quantidade: 1, desconto: lerDesconto("12.500", "percentual"), tipoDesconto: "percentual" } as ProdutoNegociado;
    expect(totalDoItem(item)).toBe(875);
  });
});

describe("telas de parâmetros de preço: aviso de alteração não salva", () => {
  const telas = globSync("src/components/*/*ParamsForm.tsx").map((f) => f.replace(/\\/g, "/"));

  it("a varredura acha as 8 telas", () => {
    expect(telas.length).toBeGreaterThanOrEqual(8);
  });

  it.each(telas)("%s: todo campo editável marca a edição", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    const edicoes = src.split("\n").filter((l) => /setTexto\(\{\s*\.\.\.texto/.test(l));
    expect(edicoes.length).toBeGreaterThan(0);
    for (const linha of edicoes) expect(linha, linha.trim()).toContain("edicao.marcarEditado()");
  });

  it.each(telas)("%s: 'Restaurar padrões' marca a edição", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    const restaurar = src.split("\n").filter((l) => l.includes("setTexto(paraTexto(defaults))"));
    expect(restaurar.length).toBe(1);
    expect(restaurar[0]).toContain("edicao.marcarEditado()");
  });

  it.each(telas)("%s: só marca salvo depois da resposta do servidor", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    const inicio = src.indexOf("async function salvar");
    expect(inicio).toBeGreaterThan(-1);
    const corpo = src.slice(inicio, src.indexOf("\n  }\n", inicio));
    const resposta = corpo.indexOf("res.ok");
    const salvo = corpo.indexOf("edicao.marcarSalvo()");
    expect(resposta).toBeGreaterThan(-1);
    expect(salvo, "marcarSalvo antes de o servidor responder").toBeGreaterThan(resposta);
  });
});
