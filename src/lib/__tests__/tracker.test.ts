import { describe, expect, it } from "vitest";
import {
  createTimeEntrySchema,
  startTimeEntrySchema,
  updateTimeEntrySchema,
  duracaoMin,
  formatarDuracao,
  ordemPreservada,
} from "../tracker/types";
import { rowTo, type Row } from "../tracker/postgres-store";
import { montarPeriodo } from "@/components/tracker/comum";

describe("montarPeriodo — turno que vira a meia-noite", () => {
  it("plantão noturno: 23:00 → 01:00 vira 2h no dia seguinte", () => {
    const p = montarPeriodo("2026-08-01", "23:00", "01:00");
    expect(p).not.toBeNull();
    expect(p!.viraDia).toBe(true);
    expect(p!.fim.getDate()).toBe(2);
    expect((p!.fim.getTime() - p!.inicio.getTime()) / 60000).toBe(120);
  });

  it("turno normal não mexe na data", () => {
    const p = montarPeriodo("2026-08-01", "09:00", "17:30");
    expect(p!.viraDia).toBe(false);
    expect(p!.fim.getDate()).toBe(1);
    expect((p!.fim.getTime() - p!.inicio.getTime()) / 60000).toBe(510);
  });

  it("início igual ao fim conta como 24h (e avisa)", () => {
    const p = montarPeriodo("2026-08-01", "08:00", "08:00");
    expect(p!.viraDia).toBe(true);
    expect((p!.fim.getTime() - p!.inicio.getTime()) / 60000).toBe(1440);
  });

  it("entrada inválida devolve null", () => {
    expect(montarPeriodo("", "23:00", "01:00")).toBeNull();
    expect(montarPeriodo("2026-08-01", "xx", "01:00")).toBeNull();
  });
});

describe("startTimeEntrySchema — iniciar cronômetro", () => {
  it("aceita corpo mínimo (tudo tem default)", () => {
    const r = startTimeEntrySchema.safeParse({});
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data).toEqual({ descricao: "", cliente: "", categoria: "", tags: [] });
    }
  });

  it("aceita tarefaId e tags", () => {
    const r = startTimeEntrySchema.safeParse({ tarefaId: "abc", tags: ["urgente"] });
    expect(r.success).toBe(true);
  });

  it("aceita metaId, que é opcional", () => {
    const r = startTimeEntrySchema.safeParse({ metaId: " meta-1 " });
    expect(r.success && r.data.metaId).toBe("meta-1");
  });
});

describe("createTimeEntrySchema — lançamento manual", () => {
  it("exige início e fim", () => {
    expect(createTimeEntrySchema.safeParse({}).success).toBe(false);
    expect(createTimeEntrySchema.safeParse({ inicio: "2026-07-30T08:00:00.000Z" }).success).toBe(false);
  });

  it("recusa fim antes (ou igual) do início", () => {
    const base = { inicio: "2026-07-30T10:00:00.000Z" };
    expect(createTimeEntrySchema.safeParse({ ...base, fim: "2026-07-30T09:00:00.000Z" }).success).toBe(false);
    expect(createTimeEntrySchema.safeParse({ ...base, fim: "2026-07-30T10:00:00.000Z" }).success).toBe(false);
  });

  it("aceita fim depois do início", () => {
    const r = createTimeEntrySchema.safeParse({ inicio: "2026-07-30T09:00:00.000Z", fim: "2026-07-30T10:30:00.000Z" });
    expect(r.success).toBe(true);
  });
});

describe("updateTimeEntrySchema", () => {
  it("todos os campos são opcionais (patch parcial)", () => {
    expect(updateTimeEntrySchema.safeParse({}).success).toBe(true);
    expect(updateTimeEntrySchema.safeParse({ descricao: "novo texto" }).success).toBe(true);
  });

  it("se só um dos dois (início/fim) vier, não valida a ordem — só quando os dois vêm juntos", () => {
    expect(updateTimeEntrySchema.safeParse({ fim: "2026-07-30T10:00:00.000Z" }).success).toBe(true);
  });

  it("com os dois, ainda recusa fim <= início", () => {
    const r = updateTimeEntrySchema.safeParse({ inicio: "2026-07-30T10:00:00.000Z", fim: "2026-07-30T09:00:00.000Z" });
    expect(r.success).toBe(false);
  });

  it('tarefaId: "" (LIMPAR) passa — a store, não o schema, decide o que fazer', () => {
    expect(updateTimeEntrySchema.safeParse({ tarefaId: "" }).success).toBe(true);
  });

  it('metaId: "" (LIMPAR) passa — desvincula a meta', () => {
    expect(updateTimeEntrySchema.safeParse({ metaId: "" }).success).toBe(true);
  });
});

/**
 * O buraco que o schema não fecha: ele só compara início e fim quando os dois
 * vêm no patch. A rota PATCH confere o estado RESULTANTE com esta função.
 */
describe("ordemPreservada — o patch aplicado sobre o registro atual", () => {
  const atual = { inicio: "2026-08-10T11:00:00.000Z", fim: "2026-08-10T12:00:00.000Z" };

  it("recusa um início novo posterior ao fim já gravado", () => {
    expect(ordemPreservada(atual, { inicio: "2026-08-10T17:00:00.000Z" })).toBe(false);
  });

  it("recusa um fim novo anterior ao início já gravado", () => {
    expect(ordemPreservada(atual, { fim: "2026-08-10T10:00:00.000Z" })).toBe(false);
  });

  it("recusa início igual ao fim resultante", () => {
    expect(ordemPreservada(atual, { inicio: "2026-08-10T12:00:00.000Z" })).toBe(false);
  });

  it("aceita um patch que não mexe no horário", () => {
    expect(ordemPreservada(atual, {})).toBe(true);
  });

  it("aceita os dois novos, em ordem", () => {
    expect(ordemPreservada(atual, { inicio: "2026-08-11T22:00:00.000Z", fim: "2026-08-12T02:00:00.000Z" })).toBe(true);
  });

  it("cronômetro em andamento não tem ordem a violar", () => {
    expect(ordemPreservada({ inicio: "2026-08-10T11:00:00.000Z" }, { inicio: "2026-08-10T17:00:00.000Z" })).toBe(true);
  });
});

describe("duracaoMin", () => {
  it("calcula a diferença entre início e fim", () => {
    expect(duracaoMin({ inicio: "2026-07-30T08:00:00.000Z", fim: "2026-07-30T09:30:00.000Z" })).toBe(90);
  });

  it("sem fim, usa `agora` (cronômetro rodando)", () => {
    const agora = new Date("2026-07-30T08:45:00.000Z");
    expect(duracaoMin({ inicio: "2026-07-30T08:00:00.000Z" }, agora)).toBe(45);
  });

  it("nunca retorna negativo (relógio do cliente atrasado, por exemplo)", () => {
    const agora = new Date("2026-07-30T07:00:00.000Z"); // antes do início
    expect(duracaoMin({ inicio: "2026-07-30T08:00:00.000Z" }, agora)).toBe(0);
  });
});

describe("formatarDuracao", () => {
  it("só minutos quando < 1h", () => expect(formatarDuracao(45)).toBe("45min"));
  it("só horas quando exato", () => expect(formatarDuracao(120)).toBe("2h"));
  it("horas e minutos", () => expect(formatarDuracao(90)).toBe("1h 30min"));
  it("zero", () => expect(formatarDuracao(0)).toBe("0min"));
});

/**
 * `rowTo` é a fronteira onde produção (Postgres) diverge do dev (JSON) — foi
 * exatamente aqui que os bugs de "valor sem formatação" e "reabrir quebrado"
 * viveram em Orçamentos. Testa contra os tipos crus que o driver devolve:
 * `timestamptz` vira Date, `jsonb` vira array/objeto já parseado.
 */
describe("rowTo — fronteira com o Postgres", () => {
  const linha = (over: Partial<Row> = {}): Row => ({
    id: "id-1",
    usuario_email: "a@gta.com",
    descricao: "Revisão de proposta",
    tarefa_id: null,
    meta_id: null,
    cliente: "Cliente X",
    categoria: "Orçamentos",
    tags: [],
    inicio: "2026-07-30T08:00:00.000Z",
    fim: null,
    criado_em: "2026-07-30T08:00:00.000Z",
    atualizado_em: "2026-07-30T08:00:00.000Z",
    ...over,
  });

  it("fim null vira undefined (cronômetro rodando) — não string vazia nem data inválida", () => {
    const e = rowTo(linha({ fim: null }));
    expect(e.fim).toBeUndefined();
  });

  it("fim com Date do driver vira ISO string", () => {
    const e = rowTo(linha({ fim: new Date("2026-07-30T09:30:00.000Z") as unknown as string }));
    expect(e.fim).toBe("2026-07-30T09:30:00.000Z");
  });

  it("inicio com Date do driver vira ISO string", () => {
    const e = rowTo(linha({ inicio: new Date("2026-07-30T08:00:00.000Z") as unknown as string }));
    expect(e.inicio).toBe("2026-07-30T08:00:00.000Z");
  });

  it("tarefa_id null vira undefined (lançamento avulso)", () => {
    expect(rowTo(linha({ tarefa_id: null })).tarefaId).toBeUndefined();
  });

  it("tarefa_id presente é preservado", () => {
    expect(rowTo(linha({ tarefa_id: "tarefa-123" })).tarefaId).toBe("tarefa-123");
  });

  it("meta_id null vira undefined (lançamento fora das metas)", () => {
    expect(rowTo(linha({ meta_id: null })).metaId).toBeUndefined();
  });

  it("meta_id presente é preservado", () => {
    expect(rowTo(linha({ meta_id: "meta-123" })).metaId).toBe("meta-123");
  });

  it("tags null (linha antiga) vira array vazio, não crasha", () => {
    expect(rowTo(linha({ tags: null as unknown as string[] })).tags).toEqual([]);
  });

  it("campos de texto null viram string vazia", () => {
    const e = rowTo(linha({ descricao: null as unknown as string, cliente: null as unknown as string, categoria: null as unknown as string }));
    expect(e.descricao).toBe("");
    expect(e.cliente).toBe("");
    expect(e.categoria).toBe("");
  });
});
