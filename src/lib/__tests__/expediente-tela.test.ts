import { beforeEach, describe, expect, it, vi } from "vitest";
import { acoesDaMeta, dataCompletaParaGravar } from "@/components/tracker/comum";
import { marcarEdicaoPendente, podeTrocarDeVista } from "@/components/tracker/pendencias";
import type { Meta } from "@/lib/expediente/types";

/**
 * Regras que as telas do Expediente aplicam antes de chamar o servidor — para
 * não oferecer um botão que vai ser recusado, nem mandar um valor pela metade.
 */

const HOJE = "2026-11-26";
const meta = (over: Partial<Meta> = {}) => ({ id: "m1", dia: "2026-11-27", status: "pendente", ...over }) as unknown as Meta;

describe("acoesDaMeta com lançamento de menos de 1 min", () => {
  it("o lançamento de 0 min protege a meta como qualquer outro", () => {
    // O servidor protege pela EXISTÊNCIA do lançamento; os minutos arredondam.
    // Um cronômetro parado em 10 s dava "0 min": a tela oferecia Excluir e Mudar
    // de dia, e o servidor recusava os dois.
    const a = acoesDaMeta(meta(), false, 0, false, HOJE, true);
    expect(a.podeMudarDia).toBe(false);
    expect(a.remover).toBe("cancelar");
    expect(a.semMudarDia).toMatch(/horas apontadas/);
  });

  it("sem lançamento nenhum, continua livre", () => {
    const a = acoesDaMeta(meta(), false, 0, false, HOJE);
    expect(a.podeMudarDia).toBe(true);
    expect(a.remover).toBe("excluir");
  });
});

describe("dataCompletaParaGravar", () => {
  it("os anos intermediários da digitação não vão ao servidor", () => {
    // Digitar 27/11/2026 no campo de data passa por 0002, 0020 e 0202.
    for (const v of ["0002-11-27", "0020-11-27", "0202-11-27"]) {
      expect(dataCompletaParaGravar(v, "2026-11-27"), v).toBe(false);
    }
    expect(dataCompletaParaGravar("2026-11-27", "2026-11-27")).toBe(true);
  });

  it("recusa vazio, formato incompleto e data antes do mínimo", () => {
    expect(dataCompletaParaGravar("", "2026-11-27")).toBe(false);
    expect(dataCompletaParaGravar("2026-11-2", "2026-11-27")).toBe(false);
    expect(dataCompletaParaGravar("2026-11-26", "2026-11-27")).toBe(false);
  });
});

describe("podeTrocarDeVista", () => {
  const confirmar = vi.fn();
  beforeEach(() => {
    confirmar.mockReset();
    (globalThis as { window?: unknown }).window = { confirm: confirmar };
    marcarEdicaoPendente("dia-2026-11-26", false);
  });

  it("sem texto pendente, troca sem perguntar", () => {
    expect(podeTrocarDeVista()).toBe(true);
    expect(confirmar).not.toHaveBeenCalled();
  });

  it("com texto pendente, pergunta — e quem desiste fica onde está", () => {
    marcarEdicaoPendente("dia-2026-11-26", true);
    confirmar.mockReturnValue(false);
    expect(podeTrocarDeVista()).toBe(false);
    // Continua pendente: a próxima troca pergunta de novo.
    expect(podeTrocarDeVista()).toBe(false);
    expect(confirmar).toHaveBeenCalledTimes(2);
  });

  it("confirmada a saída, o pendente é descartado e não pergunta outra vez", () => {
    marcarEdicaoPendente("dia-2026-11-26", true);
    confirmar.mockReturnValue(true);
    expect(podeTrocarDeVista()).toBe(true);
    expect(podeTrocarDeVista()).toBe(true);
    expect(confirmar).toHaveBeenCalledTimes(1);
  });
});
