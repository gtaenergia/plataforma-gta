import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * O histórico de metas na página da tarefa, sobre os stores de verdade (num
 * diretório temporário): o que entra na lista, em que ordem, com que horas — e
 * quem pode ver as metas de quem.
 */

const PAULO = "paulo@gta.com";
const TIAGO = "tiago@gta.com";
const AGORA = new Date("2026-10-08T18:00:00.000Z");

let cwdOriginal: string;
let tmp: string;
let historico: typeof import("@/lib/expediente/historico-tarefa").historicoDeMetasDaTarefa;
const ids: Record<string, string> = {};
const TAREFA = "11111111-1111-4111-8111-111111111111";
const OUTRA = "22222222-2222-4222-8222-222222222222";

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "historico-tarefa-"));
  process.chdir(tmp);

  const { users } = await import("@/lib/users/store");
  const store = await users();
  for (const [email, name] of [[PAULO, "Paulo Souza"], [TIAGO, "Tiago Mendes"]]) {
    await store.create({ email, name, passwordHash: "x", role: "member", comercial: false, mustChangePassword: false, active: true });
  }

  const { getExpedienteStore } = await import("@/lib/expediente/store");
  const exp = getExpedienteStore();
  const meta = async (chave: string, usuarioEmail: string, dia: string, descricao: string, extra: Record<string, unknown> = {}) => {
    const m = await exp.createMeta({
      usuarioEmail, dia, diaFim: "", ordem: 0, descricao, tarefaId: TAREFA, status: "pendente", observacao: "", motivo: "",
      planoAcao: "", encaminhamento: "", reprogramadaPara: "", origemId: "", reprogramadaDe: "", reprogramacoes: 0,
      ...extra,
    } as Parameters<typeof exp.createMeta>[0]);
    ids[chave] = m.id;
  };
  await meta("levantamento", PAULO, "2026-10-05", "Levantar as cargas", { status: "completo" });
  await meta("memorial", PAULO, "2026-10-06", "Escrever o memorial", { diaFim: "2026-10-08", status: "parcial", observacao: "Falta a revisão." });
  await meta("visita", TIAGO, "2026-10-07", "Visita técnica");
  await meta("alheia", PAULO, "2026-10-07", "Meta de outra tarefa", { tarefaId: OUTRA });
  await meta("avulsa", PAULO, "2026-10-07", "Meta sem tarefa", { tarefaId: "" });

  const { getTrackerStore } = await import("@/lib/tracker/store");
  const lancar = (usuarioEmail: string, metaId: string, inicio: string, fim?: string) =>
    getTrackerStore().create({ usuarioEmail, metaId, tarefaId: TAREFA, descricao: "", cliente: "", categoria: "", tags: [], inicio, fim });
  await lancar(PAULO, ids.levantamento, "2026-10-05T12:00:00.000Z", "2026-10-05T13:30:00.000Z");
  await lancar(PAULO, ids.memorial, "2026-10-06T12:00:00.000Z", "2026-10-06T14:00:00.000Z");
  await lancar(PAULO, ids.memorial, "2026-10-07T12:00:00.000Z", "2026-10-07T12:45:00.000Z");
  // Cronômetro em andamento na visita: conta até o instante da consulta (30 min).
  await lancar(TIAGO, ids.visita, "2026-10-08T17:30:00.000Z");
  await lancar(PAULO, ids.alheia, "2026-10-07T15:00:00.000Z", "2026-10-07T16:00:00.000Z");

  historico = (await import("@/lib/expediente/historico-tarefa")).historicoDeMetasDaTarefa;
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("historicoDeMetasDaTarefa", () => {
  it("quem acompanha a equipe vê as metas de todos, da mais recente para a mais antiga, com as horas", async () => {
    const h = await historico(TAREFA, { email: "chefe@gta.com", podeVerEquipe: true }, AGORA);
    expect(h.metas.map((m) => m.descricao)).toEqual(["Visita técnica", "Escrever o memorial", "Levantar as cargas"]);
    expect(h.metas.map((m) => m.minutos)).toEqual([30, 165, 90]);
    expect(h.totalMin).toBe(285);
    expect(h.ocultas).toBe(0);
    expect(h.metas[0]).toMatchObject({ usuarioNome: "Tiago Mendes", cronometrando: true, status: "pendente" });
    // Meta de vários dias: início e último dia; a de um dia só repete o dia.
    expect(h.metas[1]).toMatchObject({ dia: "2026-10-06", fim: "2026-10-08", status: "parcial", observacao: "Falta a revisão.", cronometrando: false });
    expect(h.metas[2]).toMatchObject({ dia: "2026-10-05", fim: "2026-10-05", usuarioNome: "Paulo Souza" });
  });

  it("sem a permissão, a pessoa vê só as próprias metas, e sabe que há outras", async () => {
    const paulo = await historico(TAREFA, { email: PAULO, podeVerEquipe: false }, AGORA);
    expect(paulo.metas.map((m) => m.descricao)).toEqual(["Escrever o memorial", "Levantar as cargas"]);
    expect(paulo.totalMin).toBe(255);
    expect(paulo.ocultas).toBe(1);

    // O e-mail da sessão pode vir com outra caixa: a comparação não depende disso.
    const tiago = await historico(TAREFA, { email: "Tiago@GTA.com", podeVerEquipe: false }, AGORA);
    expect(tiago.metas.map((m) => m.descricao)).toEqual(["Visita técnica"]);
    expect(tiago.ocultas).toBe(2);

    const outro = await historico(TAREFA, { email: "novo@gta.com", podeVerEquipe: false }, AGORA);
    expect(outro).toEqual({ metas: [], totalMin: 0, ocultas: 3 });
  });

  it("tarefa sem meta, e o id vazio, não trazem nada — nem as metas sem tarefa", async () => {
    const vazio = { metas: [], totalMin: 0, ocultas: 0 };
    expect(await historico("33333333-3333-4333-8333-333333333333", { email: PAULO, podeVerEquipe: true }, AGORA)).toEqual(vazio);
    expect(await historico("", { email: PAULO, podeVerEquipe: true }, AGORA)).toEqual(vazio);
  });
});
