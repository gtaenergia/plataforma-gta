import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * O dia do Expediente pelas ROTAS de verdade: registrar metas, encerrar com o
 * que estiver (nada é exigido desde 12/2026), ver o aviso chegar a quem
 * acompanha a equipe — e a ninguém mais —, e a meta de vários dias atravessar
 * o período.
 *
 * Mesmo arranjo do `crm-followup-rotas.test.ts`: `chdir` para um diretório
 * temporário (os stores gravam em `data/`) e só a sessão fingida.
 */

const PAULO = { email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const RAFAEL = { email: "rafael@gta.com", name: "Rafael", role: "admin" };
const TIAGO = { email: "tiago@gta.com", name: "Tiago Mendes", role: "member" };

let usuarioAtual: { email: string; name: string; role: string } | null = PAULO;

vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));
// Só o administrador acompanha a equipe neste cenário.
vi.mock("@/lib/rbac/resolve", () => ({
  temPermissao: async (u: { role: string }) => u.role === "admin",
  permissoesDoUsuario: async () => new Set<string>(),
}));

type Rotas = {
  lista: typeof import("@/app/api/expediente/route");
  metas: typeof import("@/app/api/expediente/metas/route");
  metaId: typeof import("@/app/api/expediente/metas/[id]/route");
  encerrar: typeof import("@/app/api/expediente/dias/[dia]/encerrar/route");
  reabrir: typeof import("@/app/api/expediente/dias/[dia]/reabrir/route");
  enviarSemana: typeof import("@/app/api/expediente/semanas/[semana]/enviar/route");
};
let r: Rotas;
let cwdOriginal: string;
let tmp: string;

const DIA = "2026-10-16";
const req = (corpo: unknown, metodo = "POST") =>
  new Request("http://localhost/api/expediente", { method: metodo, body: JSON.stringify(corpo) });
const get = (qs: string) => new Request(`http://localhost/api/expediente?${qs}`);
const ctxId = (id: string) => ({ params: Promise.resolve({ id }) });
const ctxDia = (dia: string) => ({ params: Promise.resolve({ dia }) });
const ctxSemana = (semana: string) => ({ params: Promise.resolve({ semana }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

async function novaMeta(descricao: string, dia = DIA, diaFim = "") {
  const res = await r.metas.POST(req({ dia, descricao, ...(diaFim ? { diaFim } : {}) }));
  expect(res.status).toBe(201);
  return (await corpoDe(res)).meta as { id: string; ordem: number; diaFim: string };
}

async function ultimoAviso(email: string) {
  const { getNotificacaoStore } = await import("@/lib/notificacoes/store");
  return (await getNotificacaoStore().listPara(email))[0];
}

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expediente-"));
  process.chdir(tmp);

  r = {
    lista: await import("@/app/api/expediente/route"),
    metas: await import("@/app/api/expediente/metas/route"),
    metaId: await import("@/app/api/expediente/metas/[id]/route"),
    encerrar: await import("@/app/api/expediente/dias/[dia]/encerrar/route"),
    reabrir: await import("@/app/api/expediente/dias/[dia]/reabrir/route"),
    enviarSemana: await import("@/app/api/expediente/semanas/[semana]/enviar/route"),
  };

  const { users } = await import("@/lib/users/store");
  const store = await users();
  for (const u of [PAULO, RAFAEL, TIAGO]) {
    await store.create({
      email: u.email, name: u.name, passwordHash: "x", role: u.role as "admin" | "member", comercial: false,
      mustChangePassword: false, active: true,
    });
  }

  // Seis horas no dia, em São Paulo: 08:00–12:00 e 14:00–16:00 (UTC−3).
  const { getTrackerStore } = await import("@/lib/tracker/store");
  for (const [inicio, fim] of [
    ["2026-10-16T11:00:00.000Z", "2026-10-16T15:00:00.000Z"],
    ["2026-10-16T17:00:00.000Z", "2026-10-16T19:00:00.000Z"],
  ]) {
    await getTrackerStore().create({ usuarioEmail: PAULO.email, descricao: "", cliente: "", categoria: "", tags: [], inicio, fim });
  }
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Expediente do dia", () => {
  const ids = { orcamento: "", revit: "" };

  it("registra as metas em ordem", async () => {
    const a = await novaMeta("Fazer orçamento solar do Residencial Ipê");
    const b = await novaMeta("Ver aulas do curso de Revit");
    ids.orcamento = a.id;
    ids.revit = b.id;
    expect([a.ordem, b.ordem]).toEqual([1, 2]);
  });

  it("encerra com as metas pendentes e sem justificativa de horário: nada é exigido", async () => {
    const res = await r.encerrar.POST(req({}), ctxDia(DIA));
    expect(res.status).toBe(200);
    const corpo = await corpoDe(res);
    // Sem jornada deduzida: só as horas apontadas.
    expect(corpo.dia).toMatchObject({ minutosApontados: 360, minutosJornada: 0, encerramentos: 1, justificativaHorario: "" });
    expect(corpo.cronometroParado).toBe(false);
    // Recebem os dois administradores — Rafael e o que o store de
    // desenvolvimento semeia. Tiago e o próprio Paulo, não.
    expect(corpo.avisados).toBe(2);

    expect(await ultimoAviso(RAFAEL.email)).toMatchObject({
      tipo: "expediente_encerrado",
      titulo: "Expediente encerrado: Paulo Souza",
      link: `/expediente?usuario=${encodeURIComponent(PAULO.email)}&dia=${DIA}`,
      mensagem: "16/10 · 0 de 2 metas concluídas · 2 pendentes · 6h apontadas.",
    });
    const { getNotificacaoStore } = await import("@/lib/notificacoes/store");
    expect(await getNotificacaoStore().listPara(TIAGO.email)).toEqual([]);
  });

  it("dia encerrado não aceita meta nova nem edição", async () => {
    expect((await r.metas.POST(req({ dia: DIA, descricao: "Outra" }))).status).toBe(409);
    expect((await r.metaId.PATCH(req({ status: "pendente" }, "PATCH"), ctxId(ids.revit))).status).toBe(409);
    expect((await r.metaId.DELETE(req({}, "DELETE"), ctxId(ids.revit))).status).toBe(409);
  });

  it("ninguém além do dono edita a meta, nem o administrador", async () => {
    await r.reabrir.POST(req({}), ctxDia(DIA));
    usuarioAtual = RAFAEL;
    expect((await r.metaId.PATCH(req({ status: "pendente" }, "PATCH"), ctxId(ids.revit))).status).toBe(403);
    usuarioAtual = PAULO;
  });

  it("reabrir, preencher e encerrar de novo avisa como atualização, sem criar meta em outro dia", async () => {
    await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(ids.revit));
    const parcial = await r.metaId.PATCH(
      req(
        {
          status: "parcial",
          observacao: "Feito considerando o consumo de setembro como a média de todos os meses.",
          planoAcao: "Refazer com o histórico completo do cliente.",
          // A tela antiga ainda aberta pode mandar o encaminhamento: é ignorado.
          encaminhamento: "reprogramar",
          reprogramadaPara: "2026-10-19",
        },
        "PATCH",
      ),
      ctxId(ids.orcamento),
    );
    expect((await corpoDe(parcial)).meta).toMatchObject({ status: "parcial", encaminhamento: "", reprogramadaPara: "" });

    const res = await r.encerrar.POST(req({}), ctxDia(DIA));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).dia.encerramentos).toBe(2);
    expect(await ultimoAviso(RAFAEL.email)).toMatchObject({
      titulo: "Expediente atualizado: Paulo Souza",
      mensagem: "16/10 · 1 de 2 metas concluídas · 1 parcial · 6h apontadas.",
    });

    const { metas } = await corpoDe(await r.lista.GET(get("desde=2026-10-16&ate=2026-10-23")));
    expect(metas.map((m: { id: string }) => m.id).sort()).toEqual([ids.orcamento, ids.revit].sort());
  });

  it("a equipe só é visível a quem acompanha", async () => {
    expect((await r.lista.GET(get("desde=2026-10-16&ate=2026-10-23&usuario=todos"))).status).toBe(403);

    usuarioAtual = RAFAEL;
    const corpo = await corpoDe(await r.lista.GET(get("desde=2026-10-16&ate=2026-10-23&usuario=todos")));
    usuarioAtual = PAULO;
    expect(corpo.participantes).toEqual([PAULO.email]);
    expect(corpo.dias).toHaveLength(1);
    // A jornada saiu do Expediente: a resposta não a traz mais.
    expect(corpo.jornadas).toBeUndefined();
  });

  it("não encerra um dia que ainda não chegou", async () => {
    await novaMeta("Planejar a semana", "2099-01-05");
    expect((await r.encerrar.POST(req({}), ctxDia("2099-01-05"))).status).toBe(409);
  });

  // 05/01/2099 é uma segunda-feira, com a meta incluída no teste anterior.
  // Semana no futuro distante: o teste não vence com o calendário.
  it("envia o planejamento da semana a quem acompanha a equipe", async () => {
    const res = await r.enviarSemana.POST(req({}), ctxSemana("2099-01-05"));
    expect(res.status).toBe(200);
    const corpo = await corpoDe(res);
    expect(corpo.plano).toMatchObject({ semana: "2099-01-05", envios: 1, metas: 1 });
    expect(corpo.avisados).toBe(2);

    expect(await ultimoAviso(RAFAEL.email)).toMatchObject({
      tipo: "expediente_planejamento",
      titulo: "Planejamento da semana: Paulo Souza",
      mensagem: "05/01 a 11/01 · 1 meta em 1 dia.",
      link: `/expediente?usuario=${encodeURIComponent(PAULO.email)}&dia=2099-01-05&visao=semana`,
    });

    const { semanas } = await corpoDe(await r.lista.GET(get("desde=2099-01-05&ate=2099-01-12")));
    expect(semanas).toEqual([expect.objectContaining({ semana: "2099-01-05", envios: 1 })]);
  });

  it("reenviar sai como atualização", async () => {
    await novaMeta("Levantamento em campo", "2099-01-07");
    const corpo = await corpoDe(await r.enviarSemana.POST(req({}), ctxSemana("2099-01-05")));
    expect(corpo.plano).toMatchObject({ envios: 2, metas: 2 });
    expect(await ultimoAviso(RAFAEL.email)).toMatchObject({
      titulo: "Planejamento atualizado: Paulo Souza",
      mensagem: "05/01 a 11/01 · 2 metas em 2 dias.",
    });
  });

  it("recusa semana que não começa na segunda, semana encerrada e semana sem metas", async () => {
    expect((await r.enviarSemana.POST(req({}), ctxSemana("2099-01-06"))).status).toBe(400);
    expect((await r.enviarSemana.POST(req({}), ctxSemana("2026-10-12"))).status).toBe(409);
    expect((await r.enviarSemana.POST(req({}), ctxSemana("2099-01-12"))).status).toBe(422);
  });

  it("recusa período inválido ou longo demais", async () => {
    expect((await r.lista.GET(get("desde=2026-10-16&ate=2026-10-16"))).status).toBe(400);
    expect((await r.lista.GET(get("desde=2026-01-01&ate=2026-12-31"))).status).toBe(400);
    expect((await r.lista.GET(get("desde=2026-02-31&ate=2026-03-02"))).status).toBe(400);
  });

  it("meta com horas não é excluída; sem elas, é", async () => {
    const { getTrackerStore } = await import("@/lib/tracker/store");
    const meta = await novaMeta("Vistoria na Escola Horizonte", "2026-10-13");
    const lancamento = await getTrackerStore().create({
      usuarioEmail: PAULO.email, metaId: meta.id, descricao: "", cliente: "", categoria: "", tags: [],
      inicio: "2026-10-13T12:00:00.000Z", fim: "2026-10-13T13:00:00.000Z",
    });

    const recusado = await r.metaId.DELETE(req({}, "DELETE"), ctxId(meta.id));
    expect(recusado.status).toBe(409);
    expect((await corpoDe(recusado)).error).toBe("Esta meta tem horas apontadas. Para retirá-la, use Cancelar meta.");

    await getTrackerStore().update(lancamento.id, { metaId: "" });
    expect((await r.metaId.DELETE(req({}, "DELETE"), ctxId(meta.id))).status).toBe(200);
  });

  it("trocar a tarefa da meta leva junto as horas já apontadas nela", async () => {
    const { getTrackerStore } = await import("@/lib/tracker/store");
    const { getTaskStore } = await import("@/lib/tasks/store");
    const tarefa = (titulo: string, cliente: string, categoria: string) =>
      getTaskStore().create({
        titulo, descricao: "", cliente, categoria, tipoDemanda: "", demandante: "operacional", responsavel: PAULO.email,
        status: "andamento", prioridade: "media", prazo: "", prazoComercial: "", prazoOperacional: "", horaComercial: "",
        horaOperacional: "", estimativaMin: 0, negociacaoId: "", serviceKey: "", criadoPor: PAULO.email,
      });
    const solar = await tarefa("Orçamento solar — Residencial Ipê", "Residencial Ipê", "Orçamentos");
    const luminarias = await tarefa("Luminárias — Escola Horizonte", "Escola Horizonte", "Projetos");

    // Meta de dois dias, com horas nos dois e um lançamento de outra meta no meio.
    const meta = await novaMeta("Levantar as cargas", "2026-10-26", "2026-10-27");
    const outra = await novaMeta("Atender o fornecedor", "2026-10-26");
    expect((await r.metaId.PATCH(req({ tarefaId: solar.id }, "PATCH"), ctxId(meta.id))).status).toBe(200);
    const lancar = (metaId: string, inicio: string, fim: string, cliente = "") =>
      getTrackerStore().create({ usuarioEmail: PAULO.email, metaId, tarefaId: solar.id, descricao: "", cliente, categoria: "Orçamentos", tags: [], inicio, fim });
    const dia1 = await lancar(meta.id, "2026-10-26T12:00:00.000Z", "2026-10-26T13:00:00.000Z", "Residencial Ipê");
    const dia2 = await lancar(meta.id, "2026-10-27T12:00:00.000Z", "2026-10-27T14:00:00.000Z", "Residencial Ipê");
    const alheio = await lancar(outra.id, "2026-10-26T14:00:00.000Z", "2026-10-26T15:00:00.000Z", "Residencial Ipê");

    // Antes, a rota recusava a troca; agora as horas acompanham a meta.
    const res = await r.metaId.PATCH(req({ tarefaId: luminarias.id }, "PATCH"), ctxId(meta.id));
    expect(res.status).toBe(200);
    const corpo = await corpoDe(res);
    expect(corpo.meta.tarefaId).toBe(luminarias.id);
    expect(corpo.lancamentosAtualizados).toBe(2);
    for (const l of [dia1, dia2]) {
      expect(await getTrackerStore().get(l.id)).toMatchObject({ tarefaId: luminarias.id, cliente: "Escola Horizonte", categoria: "Projetos" });
    }
    // O lançamento de outra meta não entra na conta.
    expect(await getTrackerStore().get(alheio.id)).toMatchObject({ tarefaId: solar.id, cliente: "Residencial Ipê" });

    // Sem tarefa: as horas ficam sem tarefa, e o cliente da antiga não fica para trás.
    expect((await corpoDe(await r.metaId.PATCH(req({ tarefaId: "" }, "PATCH"), ctxId(meta.id)))).lancamentosAtualizados).toBe(2);
    const semTarefa = await getTrackerStore().get(dia1.id);
    expect(semTarefa?.tarefaId).toBeUndefined();
    expect(semTarefa).toMatchObject({ metaId: meta.id, cliente: "", categoria: "" });

    // A mesma tarefa de novo, ou só a descrição, não mexe em lançamento nenhum.
    expect((await corpoDe(await r.metaId.PATCH(req({ tarefaId: "", descricao: "Levantar as cargas do bloco A" }, "PATCH"), ctxId(meta.id)))).lancamentosAtualizados).toBe(0);
  });

  // Por último: o cronômetro parado aqui deixaria de alcançar o presente — mas,
  // se a parada falhasse, somaria horas a todos os dias seguintes.
  it("encerrar para o cronômetro que ainda corre no dia", async () => {
    const DIA_CRONOMETRO = "2026-10-09";
    const { getTrackerStore } = await import("@/lib/tracker/store");
    const meta = await novaMeta("Vistoria", DIA_CRONOMETRO);
    await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(meta.id));
    const rodando = await getTrackerStore().create({
      usuarioEmail: PAULO.email, metaId: meta.id, descricao: "Vistoria", cliente: "", categoria: "", tags: [],
      inicio: "2026-10-09T17:00:00.000Z",
    });
    const res = await r.encerrar.POST(req({}), ctxDia(DIA_CRONOMETRO));
    expect(res.status).toBe(200);
    const corpo = await corpoDe(res);
    expect(corpo.cronometroParado).toBe(true);
    expect((await getTrackerStore().get(rodando.id))?.fim).toBeTruthy();
    // Das 14:00 à meia-noite de São Paulo: o que passa do dia não entra nele.
    expect(corpo.dia.minutosApontados).toBe(600);
  });
});

describe("meta de vários dias", () => {
  const INICIO = "2026-10-05";
  const FIM = "2026-10-07";
  let id = "";

  it("o último dia não pode ser antes do primeiro", async () => {
    const res = await r.metas.POST(req({ dia: INICIO, diaFim: "2026-10-04", descricao: "Projeto do SPDA do galpão" }));
    expect(res.status).toBe(422);
    expect((await corpoDe(res)).error).toBe("O último dia da meta não pode ser antes de 05/10.");
  });

  it("aparece em todos os dias do período", async () => {
    const meta = await novaMeta("Projeto do SPDA do galpão", INICIO, FIM);
    id = meta.id;
    expect(meta.diaFim).toBe(FIM);
    for (const [desde, ate] of [["2026-10-05", "2026-10-06"], ["2026-10-06", "2026-10-07"], ["2026-10-07", "2026-10-08"]]) {
      const { metas } = await corpoDe(await r.lista.GET(get(`desde=${desde}&ate=${ate}`)));
      expect(metas.map((m: { id: string }) => m.id)).toContain(id);
    }
    const { metas } = await corpoDe(await r.lista.GET(get("desde=2026-10-08&ate=2026-10-09")));
    expect(metas.map((m: { id: string }) => m.id)).not.toContain(id);
  });

  it("o período não encolhe para antes de um dia com horas na meta", async () => {
    const { getTrackerStore } = await import("@/lib/tracker/store");
    await getTrackerStore().create({
      usuarioEmail: PAULO.email, metaId: id, descricao: "", cliente: "", categoria: "", tags: [],
      inicio: "2026-10-06T12:00:00.000Z", fim: "2026-10-06T13:00:00.000Z",
    });
    const recusado = await r.metaId.PATCH(req({ diaFim: "2026-10-05" }, "PATCH"), ctxId(id));
    expect(recusado.status).toBe(409);
    expect((await corpoDe(recusado)).error).toBe("Esta meta tem horas apontadas em 06/10. O último dia não pode ser antes disso.");
    expect((await r.metaId.PATCH(req({ diaFim: "2026-10-04" }, "PATCH"), ctxId(id))).status).toBe(422);
  });

  it("encerrar um dia do meio avisa a meta como em andamento, e ela continua editável", async () => {
    const res = await r.encerrar.POST(req({}), ctxDia("2026-10-06"));
    expect(res.status).toBe(200);
    expect(await ultimoAviso(RAFAEL.email)).toMatchObject({
      titulo: "Expediente encerrado: Paulo Souza",
      mensagem: "06/10 · 1 em andamento (vários dias) · 1h apontadas.",
    });
    // O resultado é do último dia, que segue aberto.
    expect((await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(id))).status).toBe(200);
  });

  it("no último dia ela conta como qualquer outra, e depois de encerrado não muda", async () => {
    const res = await r.encerrar.POST(req({}), ctxDia(FIM));
    expect(res.status).toBe(200);
    expect(await ultimoAviso(RAFAEL.email)).toMatchObject({ mensagem: "07/10 · 1 de 1 meta concluída · 0min apontadas." });
    expect((await r.metaId.PATCH(req({ status: "parcial" }, "PATCH"), ctxId(id))).status).toBe(409);
    expect((await r.metaId.PATCH(req({ diaFim: "2026-10-08" }, "PATCH"), ctxId(id))).status).toBe(409);
  });
});

describe("id da meta", () => {
  it("texto que não é UUID responde 404 sem consultar o banco", async () => {
    // No Postgres a coluna é uuid: consultar com "abc" derruba a rota com 500.
    // O store JSON não reclama, então o banco de verdade é simulado aqui.
    const { getExpedienteStore } = await import("@/lib/expediente/store");
    const espiao = vi
      .spyOn(getExpedienteStore(), "getMeta")
      .mockRejectedValue(new Error('invalid input syntax for type uuid: "abc"'));
    try {
      expect((await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId("abc"))).status).toBe(404);
      expect((await r.metaId.DELETE(req({}, "DELETE"), ctxId("abc"))).status).toBe(404);
      expect(espiao).not.toHaveBeenCalled();
    } finally {
      espiao.mockRestore();
    }
  });
});

/**
 * Até 12/2026 o encerramento criava a cópia da meta reprogramada no dia
 * escolhido. Não cria mais, mas as cópias antigas continuam no banco — e a
 * exclusão da meta de origem continua cuidando delas.
 */
describe("excluir meta com cópia reprogramada (registros antigos)", () => {
  const metasDe = async (desde: string, ate: string) =>
    (await corpoDe(await r.lista.GET(get(`desde=${desde}&ate=${ate}`)))).metas as { id: string; origemId: string }[];

  /** A meta Parcial e a cópia que o encerramento antigo deixava no destino. */
  async function reprogramada(descricao: string, dia: string, destino: string) {
    usuarioAtual = PAULO;
    const origem = await novaMeta(descricao, dia);
    const { getExpedienteStore } = await import("@/lib/expediente/store");
    const store = getExpedienteStore();
    await store.updateMeta(origem.id, { status: "parcial", encaminhamento: "reprogramar", reprogramadaPara: destino });
    const copia = await store.createMeta({
      usuarioEmail: PAULO.email, dia: destino, ordem: 0, descricao, tarefaId: "", status: "pendente", observacao: "", motivo: "",
      planoAcao: "", encaminhamento: "", reprogramadaPara: "", origemId: origem.id, reprogramadaDe: dia, reprogramacoes: 1,
    });
    return { origem, copia };
  }

  it("a cópia intacta sai junto: nenhuma meta fica órfã em outro dia", async () => {
    const { origem, copia } = await reprogramada("Orçamento lançado em duplicidade", "2026-09-28", "2026-09-29");
    const res = await r.metaId.DELETE(req({}, "DELETE"), ctxId(origem.id));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).copiasRemovidas).toBe(1);
    const ids = (await metasDe("2026-09-28", "2026-10-05")).map((m) => m.id);
    expect(ids).not.toContain(origem.id);
    expect(ids).not.toContain(copia.id);
  });

  it("com a cópia já trabalhada, a origem não é excluída", async () => {
    const { origem, copia } = await reprogramada("Memorial da SE", "2026-09-21", "2026-09-22");
    const { getTrackerStore } = await import("@/lib/tracker/store");
    await getTrackerStore().create({
      usuarioEmail: PAULO.email, metaId: copia.id, descricao: "", cliente: "", categoria: "", tags: [],
      inicio: "2026-09-22T12:00:00.000Z", fim: "2026-09-22T13:00:00.000Z",
    });
    const res = await r.metaId.DELETE(req({}, "DELETE"), ctxId(origem.id));
    expect(res.status).toBe(409);
    expect((await corpoDe(res)).error).toMatch(/reprogramada para 22\/09/);
    const ids = (await metasDe("2026-09-21", "2026-09-28")).map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining([origem.id, copia.id]));
  });
});
