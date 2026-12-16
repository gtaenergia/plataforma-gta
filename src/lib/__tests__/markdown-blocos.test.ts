import { describe, expect, it } from "vitest";
import { blocosDoMarkdown, hrefSeguro, trechos, type ListaMd } from "@/lib/markdown/blocos";

/** A prévia do Markdown da base de conhecimento: os blocos e os trechos que a tela desenha. */

describe("blocosDoMarkdown", () => {
  it("títulos, parágrafos, listas com nível, citação, código, tabela e régua", () => {
    const md = [
      "# Ligação nova",
      "",
      "Primeira linha",
      "segunda linha do mesmo parágrafo.",
      "",
      "1. Reunir os documentos",
      "   - procuração",
      "2. Protocolar",
      "",
      "> Atenção ao prazo.",
      "",
      "```",
      "# isto não é título",
      "```",
      "",
      "| Documento | Quem |",
      "| --- | :---: |",
      "| Procuração | Cliente |",
      "",
      "---",
    ].join("\n");
    const b = blocosDoMarkdown(md);
    expect(b.map((x) => x.tipo)).toEqual(["titulo", "paragrafo", "lista", "citacao", "codigo", "tabela", "regua"]);
    expect(b[1]).toMatchObject({ linhas: [[{ tipo: "texto", texto: "Primeira linha" }], [{ tipo: "texto", texto: "segunda linha do mesmo parágrafo." }]] });
    // O subitem com marcador fica numa sublista própria, sem numeração; a lista de cima segue 1, 2.
    expect(b[2]).toMatchObject({
      tipo: "lista",
      ordenada: true,
      inicio: 1,
      itens: [
        { trechos: [{ texto: "Reunir os documentos" }], sublista: { ordenada: false, itens: [{ trechos: [{ texto: "procuração" }] }] } },
        { trechos: [{ texto: "Protocolar" }] },
      ],
    });
    expect((b[2] as { itens: unknown[] }).itens).toHaveLength(2);
    expect(b[4]).toEqual({ tipo: "codigo", texto: "# isto não é título" });
    expect(b[5]).toMatchObject({ tipo: "tabela", linhas: [[[{ texto: "Procuração" }], [{ texto: "Cliente" }]]] });
  });

  it("negrito, itálico, código e link; sublinhado no meio da palavra não vira itálico", () => {
    expect(trechos("**Prazo** de *30 dias* em `dias úteis`")).toEqual([
      { tipo: "negrito", filhos: [{ tipo: "texto", texto: "Prazo" }] },
      { tipo: "texto", texto: " de " },
      { tipo: "italico", filhos: [{ tipo: "texto", texto: "30 dias" }] },
      { tipo: "texto", texto: " em " },
      { tipo: "codigo", texto: "dias úteis" },
    ]);
    expect(trechos("arquivo_de_teste")).toEqual([{ tipo: "texto", texto: "arquivo_de_teste" }]);
    expect(trechos("[portal](https://exemplo.com)")).toEqual([{ tipo: "link", href: "https://exemplo.com", filhos: [{ tipo: "texto", texto: "portal" }] }]);
  });

  it("só vira link o que aponta para http(s), e-mail ou caminho da plataforma; HTML continua texto", () => {
    expect(hrefSeguro("javascript:alert(1)")).toBeNull();
    expect(hrefSeguro("//outro.site")).toBeNull();
    expect(hrefSeguro("/tarefas")).toBe("/tarefas");
    expect(hrefSeguro("mailto:contato@exemplo.com")).toBe("mailto:contato@exemplo.com");
    expect(trechos("[clique](javascript:alert(1))")[0]).toEqual({ tipo: "texto", texto: "clique" });
    expect(blocosDoMarkdown("<script>alert(1)</script>")).toEqual([{ tipo: "paragrafo", linhas: [[{ tipo: "texto", texto: "<script>alert(1)</script>" }]] }]);
  });

  it("lista com três níveis e volta ao nível de cima", () => {
    const [lista] = blocosDoMarkdown("- a\n  - b\n    - c\n- d") as ListaMd[];
    expect(lista.itens).toHaveLength(2);
    expect(lista.itens[0].sublista!.itens[0].sublista).toMatchObject({ itens: [{ trechos: [{ texto: "c" }] }] });
  });

  it("texto vazio não tem blocos", () => {
    expect(blocosDoMarkdown("\n \n")).toEqual([]);
  });
});
