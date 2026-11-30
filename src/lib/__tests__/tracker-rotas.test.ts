import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Meta } from "@/lib/expediente/types";
import type { Task } from "@/lib/tasks/types";

/**
 * As horas lançadas na meta do dia, pelas ROTAS do Apontamentos: a tarefa vem
 * da meta, e não da tela; cliente e categoria vêm da tarefa só quando chegam
 * vazios; e o servidor recusa sozinho a meta de outra pessoa, de outro dia ou
 * de dia já encerrado.
 *
 * Mesmo arranjo do `expediente-rotas.test.ts`: `chdir` para um diretório
 * temporário (os stores gravam em `data/`) e só a sessão fingida.
 */

const PAULO = { email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const TIAGO = { email: "tiago@gta.com", name: "Tiago Mendes", role: "member" };
const RAFAEL = { email: "rafael@gta.com", name: "Rafael", role: "admin" };

let usuarioAtual: { email: string; name: string; role: string } | null = PAULO;

vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));
vi.mock("@/lib/rbac/resolve", () => ({
  temPermissao: async (u: { role: string }) => u.role === "admin",
  permissoesDoUsuario: async () => new Set<string>(),
}));

type Rotas = {
  lista: typeof import("@/app/api/tracker/route");
  id: typeof import("@/app/api/tracker/[id]/route");
};
let r: Rotas;
let cwdOriginal: string;
let tmp: string;

const req = (corpo: unknown, metodo = "POST") =>
  new Request("http://localhost/api/tracker", { method: metodo, body: JSON.stringify(corpo) });
const ctxId = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

const tarefas: Record<"solar" | "luminarias", Task> = {} as Record<"solar" | "luminarias", Task>;
const metas: Record<string, Meta> = {};

async function trackerStore() {
  return (await import("@/lib/tracker/store")).getTrackerStore();
}
async function expedienteStore() {
  return (await import("@/lib/expediente/store")).getExpedienteStore();
}

async function novaMeta(usuarioEmail: string, dia: string, tarefaId: string, descricao = "Meta"): Promise<Meta> {
  return (await expedienteStore()).createMeta({
    usuarioEmail, dia, ordem: 1, descricao, tarefaId, status: "pendente", observacao: "", motivo: "", planoAcao: "",
    encaminhamento: "", reprogramadaPara: "", origemId: "", reprogramadaDe: "", reprogramacoes: 0,
  });
}

async function encerrarDia(usuarioEmail: string, dia: string) {
  await (await expedienteStore()).salvarDia({
    usuarioEmail, dia, encerradoEm: "2026-10-23T21:00:00.000Z", encerramentos: 1, justificativaHorario: "",
    minutosApontados: 0, minutosJornada: 0,
  });
}

async function lancamentosDe(email: string) {
  return (await trackerStore()).list({ usuarioEmail: email, desde: "2026-01-01T00:00:00.000Z", ate: "2100-01-01T00:00:00.000Z" });
}

/** Congela só o relógio (`Date`), para o cronômetro começar num instante conhecido. */
async function noInstante<T>(iso: string, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tracker-rotas-"));
  process.chdir(tmp);

  r = {
    lista: await import("@/app/api/tracker/route"),
    id: await import("@/app/api/tracker/[id]/route"),
  };

  const { getTaskStore } = await import("@/lib/tasks/store");
  const tarefa = (titulo: string, cliente: string, categoria: string) =>
    getTaskStore().create({
      titulo, descricao: "", cliente, categoria, tipoDemanda: "", demandante: "operacional", responsavel: PAULO.email,
      status: "andamento", prioridade: "media", prazo: "", prazoComercial: "", prazoOperacional: "", horaComercial: "",
      horaOperacional: "", estimativaMin: 0, negociacaoId: "", serviceKey: "", criadoPor: PAULO.email,
    });
  tarefas.solar = await tarefa("Orçamento solar — Residencial Ipê", "Residencial Ipê", "Orçamentos");
  tarefas.luminarias = await tarefa("Luminárias — Escola Horizonte", "Escola Horizonte", "Projetos");

  metas.gab20 = await novaMeta(PAULO.email, "2026-10-20", tarefas.solar.id, "Fazer orçamento solar do Residencial Ipê");
  metas.gab20Avulsa = await novaMeta(PAULO.email, "2026-10-20", "", "Ver aulas do curso de Revit");
  metas.gab21 = await novaMeta(PAULO.email, "2026-10-21", tarefas.solar.id);
  metas.gab22 = await novaMeta(PAULO.email, "2026-10-22", tarefas.solar.id);
  metas.gab19 = await novaMeta(PAULO.email, "2026-10-19", tarefas.solar.id);
  metas.eug20 = await novaMeta(TIAGO.email, "2026-10-20", tarefas.solar.id);
  metas.mat20 = await novaMeta(RAFAEL.email, "2026-10-20", "");
  metas.gab20Cancelada = (await (await expedienteStore()).updateMeta(
    (await novaMeta(PAULO.email, "2026-10-20", tarefas.solar.id, "Vistoria adiada pelo cliente")).id,
    { status: "cancelada", motivo: "cliente" },
  ))!;
  // 06/01/2099: o cronômetro roda num relógio congelado, longe do calendário real.
  metas.vistoria = await novaMeta(PAULO.email, "2099-01-06", tarefas.solar.id, "Vistoria");
  metas.relatorio = await novaMeta(PAULO.email, "2099-01-06", tarefas.luminarias.id, "Relatório");
  await encerrarDia(PAULO.email, "2026-10-19");
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

// 20/10/2026, 08:00–10:00 em São Paulo.
const MANHA_20 = { inicio: "2026-10-20T11:00:00.000Z", fim: "2026-10-20T13:00:00.000Z" };

describe("Lançamento manual com meta", () => {
  const ids = { comMeta: "", avulsa: "" };

  it("grava a tarefa da meta e ignora a enviada pela tela", async () => {
    const res = await r.lista.POST(
      req({ descricao: "Orçamento", metaId: metas.gab20.id, tarefaId: tarefas.luminarias.id, ...MANHA_20 }),
    );
    expect(res.status).toBe(201);
    const { entrada } = await corpoDe(res);
    expect(entrada).toMatchObject({
      metaId: metas.gab20.id,
      tarefaId: tarefas.solar.id,
      cliente: "Residencial Ipê",
      categoria: "Orçamentos",
      usuarioEmail: PAULO.email,
    });
    ids.comMeta = entrada.id;
  });

  it("cliente e categoria digitados prevalecem; só o vazio vem da tarefa", async () => {
    const { entrada } = await corpoDe(
      await r.lista.POST(req({ metaId: metas.gab20.id, cliente: "Residencial Ipê (obra 2)", categoria: "", ...MANHA_20 })),
    );
    expect(entrada).toMatchObject({ cliente: "Residencial Ipê (obra 2)", categoria: "Orçamentos" });
  });

  it("meta avulsa não leva tarefa nenhuma e mantém o cliente digitado", async () => {
    const { entrada } = await corpoDe(
      await r.lista.POST(req({ metaId: metas.gab20Avulsa.id, tarefaId: tarefas.luminarias.id, cliente: "Interno", ...MANHA_20 })),
    );
    expect(entrada.metaId).toBe(metas.gab20Avulsa.id);
    expect(entrada.tarefaId).toBeUndefined();
    expect(entrada.cliente).toBe("Interno");
  });

  it("sem meta, o lançamento é gravado como veio", async () => {
    const res = await r.lista.POST(req({ metaId: "", tarefaId: tarefas.luminarias.id, cliente: "Escola Horizonte", ...MANHA_20 }));
    expect(res.status).toBe(201);
    const { entrada } = await corpoDe(res);
    expect(entrada.metaId).toBeUndefined();
    expect(entrada).toMatchObject({ tarefaId: tarefas.luminarias.id, cliente: "Escola Horizonte" });
    ids.avulsa = entrada.id;
  });

  it("o turno das 22h de São Paulo entra na meta do próprio dia", async () => {
    const res = await r.lista.POST(
      req({ metaId: metas.gab20.id, inicio: "2026-10-21T01:00:00.000Z", fim: "2026-10-21T05:00:00.000Z" }),
    );
    expect(res.status).toBe(201);
  });

  it("recusa meta de outra pessoa, de outro dia, cancelada, de dia encerrado e inexistente, sem gravar nada", async () => {
    const antes = (await lancamentosDe(PAULO.email)).length;
    const tentar = async (metaId: string, horario = MANHA_20) => {
      const res = await r.lista.POST(req({ metaId, ...horario }));
      return { status: res.status, error: (await corpoDe(res)).error };
    };

    expect(await tentar(metas.eug20.id)).toEqual({ status: 422, error: "A meta escolhida pertence a outra pessoa." });
    expect(await tentar(metas.gab21.id)).toEqual({
      status: 422,
      error: "A meta escolhida é de 21/10; o lançamento começa em 20/10. Escolha uma meta do dia ou deixe sem meta.",
    });
    expect(await tentar(metas.gab19.id, { inicio: "2026-10-19T11:00:00.000Z", fim: "2026-10-19T12:00:00.000Z" })).toEqual({
      status: 409,
      error: "O expediente de 19/10 está encerrado. Reabra-o para vincular horas às metas dele.",
    });
    expect(await tentar(metas.gab20Cancelada.id)).toEqual({ status: 409, error: "Esta meta foi cancelada." });
    expect(await tentar("3f2b8c1e-0000-4000-8000-000000000000")).toEqual({ status: 422, error: "Meta não encontrada." });
    expect(await tentar("não-é-um-id")).toEqual({ status: 422, error: "Meta não encontrada." });

    expect(await lancamentosDe(PAULO.email)).toHaveLength(antes);
  });

  describe("edição", () => {
    it("o administrador liga o lançamento de outra pessoa a uma meta dela, e não a uma dele", async () => {
      usuarioAtual = RAFAEL;
      try {
        const propria = await r.id.PATCH(req({ metaId: metas.mat20.id }, "PATCH"), ctxId(ids.avulsa));
        expect(propria.status).toBe(422);
        expect((await corpoDe(propria)).error).toBe("A meta escolhida pertence a outra pessoa.");

        const res = await r.id.PATCH(req({ metaId: metas.gab20.id }, "PATCH"), ctxId(ids.avulsa));
        expect(res.status).toBe(200);
        const { entrada } = await corpoDe(res);
        // A tarefa vem da meta. Ela mudou, então o cliente que o corpo não
        // trouxe sai da tarefa nova: "Escola Horizonte" era o da tarefa anterior.
        expect(entrada).toMatchObject({
          usuarioEmail: PAULO.email,
          metaId: metas.gab20.id,
          tarefaId: tarefas.solar.id,
          cliente: "Residencial Ipê",
          categoria: "Orçamentos",
        });
      } finally {
        usuarioAtual = PAULO;
      }
    });

    it("trocar de meta com o cliente no corpo mantém o cliente enviado", async () => {
      const { entrada: avulsa } = await corpoDe(
        await r.lista.POST(req({ tarefaId: tarefas.luminarias.id, cliente: "Escola Horizonte", categoria: "Projetos", ...MANHA_20 })),
      );
      const { entrada } = await corpoDe(
        await r.id.PATCH(req({ metaId: metas.gab20.id, cliente: "Residencial Ipê (obra 2)" }, "PATCH"), ctxId(avulsa.id)),
      );
      expect(entrada).toMatchObject({ tarefaId: tarefas.solar.id, cliente: "Residencial Ipê (obra 2)", categoria: "Orçamentos" });
    });

    it("levar o início para outro dia com a meta vinculada é recusado", async () => {
      const res = await r.id.PATCH(
        req({ inicio: "2026-10-21T11:00:00.000Z", fim: "2026-10-21T13:00:00.000Z" }, "PATCH"),
        ctxId(ids.comMeta),
      );
      expect(res.status).toBe(422);
      expect((await corpoDe(res)).error).toBe(
        "A meta escolhida é de 20/10; o lançamento começa em 21/10. Escolha uma meta do dia ou deixe sem meta.",
      );
      expect((await (await trackerStore()).get(ids.comMeta))?.inicio).toBe(MANHA_20.inicio);
    });

    it("a tarefa enviada na edição não troca a da meta", async () => {
      // É o que o formulário de edição atual faz: manda a tarefa em todo salvamento.
      const res = await r.id.PATCH(
        req({ descricao: "Orçamento revisado", tarefaId: tarefas.luminarias.id, inicio: MANHA_20.inicio }, "PATCH"),
        ctxId(ids.comMeta),
      );
      expect((await corpoDe(res)).entrada).toMatchObject({ descricao: "Orçamento revisado", tarefaId: tarefas.solar.id });
    });

    it('metaId "" desvincula a meta e mantém a tarefa', async () => {
      const res = await r.id.PATCH(req({ metaId: "" }, "PATCH"), ctxId(ids.comMeta));
      expect(res.status).toBe(200);
      const gravado = await (await trackerStore()).get(ids.comMeta);
      expect(gravado?.metaId).toBeUndefined();
      expect(gravado?.tarefaId).toBe(tarefas.solar.id);
      const arquivo = JSON.parse(fs.readFileSync(path.join(tmp, "data", "tracker.json"), "utf8"));
      expect(arquivo.find((e: { id: string }) => e.id === ids.comMeta)).not.toHaveProperty("metaId");
    });

    it("excluir um lançamento com meta de dia aberto é aceito", async () => {
      const { entrada } = await corpoDe(await r.lista.POST(req({ metaId: metas.gab20.id, ...MANHA_20 })));
      const res = await r.id.DELETE(req({}, "DELETE"), ctxId(entrada.id));
      expect(res.status).toBe(200);
      expect(await (await trackerStore()).get(entrada.id)).toBeNull();
    });

    // Uma regra só: o que muda as horas da meta — desvincular, início, fim,
    // exclusão — exige o dia aberto; o resto do lançamento continua editável.
    it("no dia encerrado, as horas da meta não mudam; o resto do lançamento, sim", async () => {
      const horario = { inicio: "2026-10-22T11:00:00.000Z", fim: "2026-10-22T12:00:00.000Z" };
      const { entrada } = await corpoDe(await r.lista.POST(req({ metaId: metas.gab22.id, ...horario })));
      await encerrarDia(PAULO.email, "2026-10-22");
      const recusa = async (res: Response) => ({ status: res.status, error: (await corpoDe(res)).error });
      const alterar = { status: 409, error: "O expediente de 22/10 está encerrado. Reabra-o para alterar as horas das metas dele." };

      expect(await recusa(await r.id.PATCH(req({ metaId: "" }, "PATCH"), ctxId(entrada.id)))).toEqual({
        status: 409,
        error: "O expediente de 22/10 está encerrado. Reabra-o para desvincular horas das metas dele.",
      });
      expect(await recusa(await r.id.PATCH(req({ fim: "2026-10-22T15:00:00.000Z" }, "PATCH"), ctxId(entrada.id)))).toEqual(alterar);
      expect(await recusa(await r.id.PATCH(req({ inicio: "2026-10-22T11:15:00.000Z" }, "PATCH"), ctxId(entrada.id)))).toEqual(alterar);
      expect(await recusa(await r.id.DELETE(req({}, "DELETE"), ctxId(entrada.id)))).toEqual(alterar);
      expect(await (await trackerStore()).get(entrada.id)).toMatchObject({ metaId: metas.gab22.id, ...horario });

      // O formulário de edição reenvia o horário intacto junto com o resto.
      const descricao = await r.id.PATCH(req({ descricao: "Memorial", ...horario }, "PATCH"), ctxId(entrada.id));
      expect(descricao.status).toBe(200);
      expect((await corpoDe(descricao)).entrada).toMatchObject({ descricao: "Memorial", metaId: metas.gab22.id });
    });
  });
});

describe("Cronômetro com meta", () => {
  const ids = { vistoria: "", relatorio: "" };

  it("iniciar a meta com outro cronômetro rodando encerra o anterior no mesmo instante", async () => {
    await noInstante("2099-01-06T12:00:00.000Z", async () => {
      const { entrada } = await corpoDe(await r.lista.POST(req({ descricao: "Vistoria", metaId: metas.vistoria.id })));
      ids.vistoria = entrada.id;
    });

    const segundo = await noInstante("2099-01-06T12:45:00.000Z", async () =>
      corpoDe(await r.lista.POST(req({ descricao: "Relatório", metaId: metas.relatorio.id, tarefaId: tarefas.solar.id }))),
    );
    expect(segundo.entrada).toMatchObject({
      metaId: metas.relatorio.id,
      tarefaId: tarefas.luminarias.id,
      cliente: "Escola Horizonte",
      inicio: "2099-01-06T12:45:00.000Z",
    });
    expect(segundo.entrada.fim).toBeUndefined();
    ids.relatorio = segundo.entrada.id;

    // Sem lacuna nem sobreposição: o fim de um é o início do outro.
    expect((await (await trackerStore()).get(ids.vistoria))?.fim).toBe("2099-01-06T12:45:00.000Z");
  });

  it("um início recusado não para o cronômetro em andamento", async () => {
    const res = await noInstante("2099-01-06T13:00:00.000Z", () => r.lista.POST(req({ metaId: metas.gab20.id })));
    expect(res.status).toBe(422);
    const rodando = await (await trackerStore()).getRodando(PAULO.email);
    expect(rodando?.id).toBe(ids.relatorio);
    expect(rodando?.fim).toBeUndefined();
  });

  // Dois inícios simultâneos (dois toques com a rede lenta) deixavam dois
  // cronômetros abertos, e só o mais recente aparecia na tela.
  it("o próximo início fecha todos os cronômetros abertos, não só o mais recente", async () => {
    const store = await trackerStore();
    const perdido = await store.create({
      usuarioEmail: PAULO.email, metaId: metas.vistoria.id, descricao: "Vistoria", cliente: "", categoria: "", tags: [],
      inicio: "2099-01-06T12:50:00.000Z",
    });

    const { entrada } = await noInstante("2099-01-06T13:30:00.000Z", async () =>
      corpoDe(await r.lista.POST(req({ descricao: "Vistoria", metaId: metas.vistoria.id }))),
    );
    expect((await store.get(ids.relatorio))?.fim).toBe("2099-01-06T13:30:00.000Z");
    expect((await store.get(perdido.id))?.fim).toBe("2099-01-06T13:30:00.000Z");
    expect((await store.getRodando(PAULO.email))?.id).toBe(entrada.id);
  });
});
