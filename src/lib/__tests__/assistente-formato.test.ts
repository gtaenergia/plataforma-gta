import { describe, expect, it } from "vitest";
import { rotuloDoLink, segmentar, trechosDaLinha } from "@/lib/assistente/formato";

/** A resposta do assistente repartida para a tela: o que vira lista, negrito e link — e o que NÃO vira. */

describe("trechosDaLinha", () => {
  it("negrito só com o par fechado", () => {
    expect(trechosDaLinha("Há **3 tarefas** atrasadas.")).toEqual([
      { tipo: "texto", texto: "Há " },
      { tipo: "negrito", texto: "3 tarefas" },
      { tipo: "texto", texto: " atrasadas." },
    ]);
    // O texto ainda está chegando: o "**" sem par fica como veio.
    expect(trechosDaLinha("Há **3 tare")).toEqual([{ tipo: "texto", texto: "Há **3 tare" }]);
  });

  it("caminho interno vira link, sem a pontuação que fecha a frase", () => {
    expect(trechosDaLinha("Veja em /tarefas/abc-123.")).toEqual([
      { tipo: "texto", texto: "Veja em " },
      { tipo: "link", texto: "/tarefas/abc-123", href: "/tarefas/abc-123" },
      { tipo: "texto", texto: "." },
    ]);
    expect(trechosDaLinha("Abra /expediente?dia=2026-12-14, na vista Dia")[1]).toEqual({
      tipo: "link", texto: "/expediente?dia=2026-12-14", href: "/expediente?dia=2026-12-14",
    });
    expect(trechosDaLinha("(/crm/negociacoes/9f1c)")[1]).toMatchObject({ tipo: "link", href: "/crm/negociacoes/9f1c" });
  });

  it("o link de um registro mostra o que ele abre, e não o identificador", () => {
    const id = "bae8f5d2-7e62-4c77-9fa5-4196d4873027";
    expect(trechosDaLinha(`prazo em 10/12: /tarefas/${id}`)[1]).toEqual({ tipo: "link", texto: "Abrir a tarefa", href: `/tarefas/${id}` });
    expect(rotuloDoLink(`/crm/negociacoes/${id}`)).toBe("Abrir a negociação");
    expect(rotuloDoLink(`/crm/clientes/${id}?aba=contatos`)).toBe("Abrir o cliente");
    expect(rotuloDoLink(`/aprovacoes/${id}`)).toBe("Abrir");
    // Tela, e não registro: o endereço é legível e fica como está.
    expect(rotuloDoLink("/tarefas")).toBe("/tarefas");
    expect(rotuloDoLink("/expediente?dia=2026-12-14")).toBe("/expediente?dia=2026-12-14");
    expect(trechosDaLinha("/fornecedores")).toEqual([{ tipo: "link", texto: "/fornecedores", href: "/fornecedores" }]);
  });

  it("endereço de fora e caminho desconhecido continuam texto", () => {
    const semLink = (s: string) => expect(trechosDaLinha(s).every((t) => t.tipo !== "link")).toBe(true);
    semLink("Acesse https://exemplo.com/tarefas/1 para ver");
    semLink("Acesse //exemplo.com/tarefas");
    semLink("O arquivo fica em /etc/passwd");
    semLink("A fração 3/tarefas não é caminho");
    semLink("javascript:alert(1)");
    semLink("exemplo.com/tarefas/1");
    // Área conhecida, mas colada em outra palavra: não é o caminho da plataforma.
    semLink("/tarefasdeoutro");
  });

  it("link dentro de negrito continua link", () => {
    expect(trechosDaLinha("**Abra /ajuda agora**")).toEqual([
      { tipo: "negrito", texto: "Abra " },
      { tipo: "link", texto: "/ajuda", href: "/ajuda" },
      { tipo: "negrito", texto: " agora" },
    ]);
  });
});

describe("segmentar", () => {
  it("separa parágrafos e listas, e junta linhas seguidas", () => {
    const blocos = segmentar("Encontrei duas tarefas:\n\n- Memorial\n- Vistoria\n\nPrimeira linha\nSegunda linha");
    expect(blocos.map((b) => b.tipo)).toEqual(["paragrafo", "lista", "paragrafo"]);
    expect(blocos[1]).toMatchObject({ itens: [[{ texto: "Memorial" }], [{ texto: "Vistoria" }]] });
    expect(blocos[2]).toMatchObject({ linhas: [[{ texto: "Primeira linha" }], [{ texto: "Segunda linha" }]] });
  });

  it("aceita os marcadores comuns e a lista colada no parágrafo", () => {
    const blocos = segmentar("Itens:\n* um\n• dois\n- três");
    expect(blocos.map((b) => b.tipo)).toEqual(["paragrafo", "lista"]);
    expect(blocos[1]).toMatchObject({ tipo: "lista", ordenada: false });
    expect(blocos[1].tipo === "lista" && blocos[1].itens).toHaveLength(3);
  });

  it("o passo a passo numerado continua numerado, e separado dos marcadores", () => {
    const blocos = segmentar("1. Abra /expediente\n2) Escolha o dia\n10. Clique em Adicionar\n- observação");
    expect(blocos).toMatchObject([
      { tipo: "lista", ordenada: true, itens: [[{ texto: "Abra " }, { tipo: "link", href: "/expediente" }], [{ texto: "Escolha o dia" }], [{ texto: "Clique em Adicionar" }]] },
      { tipo: "lista", ordenada: false, itens: [[{ texto: "observação" }]] },
    ]);
  });

  it("título escapado do modelo perde o marcador; texto vazio não gera bloco", () => {
    expect(segmentar("## Resumo")).toEqual([{ tipo: "paragrafo", linhas: [[{ tipo: "texto", texto: "Resumo" }]] }]);
    expect(segmentar("")).toEqual([]);
    expect(segmentar("\n\n  \r\n")).toEqual([]);
  });

  it("um hífen no meio da frase, ou uma data, não vira lista", () => {
    expect(segmentar("Prazo: 14/12 - quinta-feira").map((b) => b.tipo)).toEqual(["paragrafo"]);
    expect(segmentar("14/12 é o prazo").map((b) => b.tipo)).toEqual(["paragrafo"]);
  });
});
