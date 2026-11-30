import { describe, expect, it } from "vitest";
import { rotuloParaLancamento, tarefasParaLancamento } from "@/lib/tasks/selecao";
import type { Task } from "@/lib/tasks/types";

/**
 * Quais tarefas a Nova meta e o Apontamento oferecem, depois que a conclusão
 * passou a ter duas etapas (entregue → verificada).
 */

const t = (id: string, status: Task["status"], responsavel = "paulo@gta.com") => ({
  id,
  titulo: `Tarefa ${id}`,
  status,
  responsavel,
});

describe("tarefasParaLancamento", () => {
  const lista = [
    t("1", "entregue"),
    t("2", "andamento"),
    t("3", "concluida"),
    t("4", "afazer", "rafael@gta.com"),
    t("5", "continuo"),
    t("6", "entregue", "rafael@gta.com"),
    t("7", "atraso", " Paulo@GTA.com "),
  ];

  it("a verificada fica de fora; a entregue continua, no fim do seu grupo", () => {
    const { minhas, outras } = tarefasParaLancamento(lista, "paulo@gta.com");
    expect(minhas.map((x) => x.id)).toEqual(["2", "5", "7", "1"]);
    expect(outras.map((x) => x.id)).toEqual(["4", "6"]);
  });

  it("nenhum status ativo some — só a verificada", () => {
    const { minhas, outras } = tarefasParaLancamento(lista, "paulo@gta.com");
    const oferecidas = new Set([...minhas, ...outras].map((x) => x.id));
    expect([...oferecidas].sort()).toEqual(["1", "2", "4", "5", "6", "7"]);
  });

  it("e-mail comparado sem caixa e sem espaço", () => {
    const { minhas } = tarefasParaLancamento([t("7", "atraso", " Paulo@GTA.com ")], "PAULO@gta.com ");
    expect(minhas).toHaveLength(1);
  });
});

describe("rotuloParaLancamento", () => {
  it("só a entregue ganha a marca", () => {
    expect(rotuloParaLancamento({ titulo: "Memorial", status: "entregue" })).toBe("Memorial (aguardando verificação)");
    for (const status of ["afazer", "andamento", "atraso", "continuo", "concluida"] as const) {
      expect(rotuloParaLancamento({ titulo: "Memorial", status })).toBe("Memorial");
    }
  });
});
