import { describe, expect, it } from "vitest";
import { INSTRUCOES } from "@/lib/assistente/prompt";
import { FERRAMENTAS } from "@/lib/assistente/ferramentas";

/**
 * A assistente fala da GTA como alguém da casa (pedido do dono, 16/12/2026):
 * ao perguntarem sobre a empresa, ela respondia "Segundo o arquivo 'História,
 * cultura e estrutura da GTA', o resumo é este", porque a instrução mandava
 * citar o arquivo. O conhecimento é dela; a fonte só aparece se perguntarem.
 */
describe("voz da assistente sobre a GTA", () => {
  it("a instrução não pede para citar o arquivo, e proíbe as fórmulas de quem leu", () => {
    expect(INSTRUCOES).not.toMatch(/Diga de qual arquivo/);
    expect(INSTRUCOES).toContain("Esse conhecimento é seu");
    expect(INSTRUCOES).toContain('Não diga "segundo o arquivo"');
    expect(INSTRUCOES).toContain("Só explique de onde veio a informação se a pessoa perguntar");
  });

  it("continua fiel ao texto e admite quando não sabe", () => {
    expect(INSTRUCOES).toContain("Seja fiel ao texto");
    expect(INSTRUCOES).toContain("diga que não tem essa informação sobre a GTA");
  });

  it("a ferramenta se apresenta como o que a assistente sabe sobre a empresa", () => {
    const f = FERRAMENTAS.find((x) => x.definicao.name === "consultar_conhecimento")!;
    expect(f.definicao.description).toMatch(/^Base de conhecimento da GTA: o que você sabe sobre a própria empresa/);
  });
});
