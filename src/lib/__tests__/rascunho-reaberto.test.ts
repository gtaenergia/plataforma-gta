import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { precoInformado } from "@/lib/propostas/rascunho";

/**
 * Rascunho reaberto por `/nova/{chave}?proposta=ID`.
 *
 * Dois defeitos que só aparecem ao REABRIR, e que a Proposta com IA e o CRM
 * tornaram comuns (os dois criam o rascunho e mandam a pessoa ao configurador):
 *
 * 1. `gerar()` só salvava quando ainda não havia id — no rascunho reaberto o
 *    que mudou depois de abrir não chegava ao banco.
 * 2. A reabertura travava o preço (`precoTocado = true`) mesmo com o campo
 *    vazio — o rascunho sem preço nunca recebia o sugerido.
 *
 * Os testes de fonte seguem o raciocínio de `configuradores-persistem-equipe`:
 * não há como exercitar dez telas React sem montá-las.
 */

const CONFIGURADORES = globSync("src/components/**/*Configurator.tsx").map((f: string) => f.replace(/\\/g, "/"));

describe("precoInformado", () => {
  it.each([
    [undefined],
    [null],
    [""],
    ["   "],
    ["0"],
    ["0,00"],
    [0],
  ])("%j não é preço: o configurador aplica o sugerido", (v) => {
    expect(precoInformado(v)).toBe(false);
  });

  it.each([["12.345,67"], ["1500"], ["R$ 2.500,00"], [1500]])("%j é preço salvo: trava a sugestão", (v) => {
    expect(precoInformado(v)).toBe(true);
  });

  it("com dois campos (Rede MT), basta um preenchido", () => {
    expect(precoInformado("0", "0")).toBe(false);
    expect(precoInformado(undefined, undefined)).toBe(false);
    expect(precoInformado("0,00", "8.000,00")).toBe(true);
  });
});

describe("configuradores com rascunho reaberto", () => {
  const comGerar = CONFIGURADORES.filter((f) => /propostaId: id/.test(readFileSync(f, "utf8")));

  it("a lista não está vazia (o glob achou os configuradores)", () => {
    expect(comGerar.length).toBeGreaterThanOrEqual(10);
  });

  it.each(comGerar)("%s salva sempre antes de gerar", (arquivo) => {
    const src = readFileSync(arquivo, "utf8");
    const corpo = src.slice(src.indexOf("async function gerar("));
    expect(corpo, "gerar() não chama salvar").toContain("const id = await salvar(true);");
    // O padrão antigo: só salvava sem id, e o rascunho reaberto já tem id.
    expect(src).not.toMatch(/if \(!id\)\s*\{?\s*id = \(await salvar\(true\)\)/);
  });

  const comSugestao = CONFIGURADORES.filter((f) => readFileSync(f, "utf8").includes("precoTocado"));

  it.each(comSugestao)("%s só trava a sugestão quando o preço salvo existe", (arquivo) => {
    expect(readFileSync(arquivo, "utf8")).toContain("precoInformado(");
  });
});
