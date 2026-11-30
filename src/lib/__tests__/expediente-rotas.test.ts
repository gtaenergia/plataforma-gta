import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * O dia do Expediente pelas ROTAS de verdade: registrar metas, tentar encerrar
 * com pendência, preencher, encerrar, ver a meta reprogramada aparecer no dia
 * escolhido e o aviso chegar a quem acompanha a equipe — e a ninguém mais.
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

async function novaMeta(descricao: string, dia = DIA) {
  const res = await r.metas.POST(req({ dia, descricao }));
  expect(res.status).toBe(201);
  return (await corpoDe(res)).meta as { id: string; ordem: number };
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

  it("recusa encerrar com meta sem classificação e horário sem justificativa", async () => {
    const res = await r.encerrar.POST(req({}), ctxDia(DIA));
    expect(res.status).toBe(422);
    const { pendencias } = await corpoDe(res);
    // Duas metas pendentes + seis horas apontadas contra a jornada padrão de oito.
    expect(pendencias).toHaveLength(3);
    expect(pendencias[2].mensagem).toContain("6h");
  });

  it("encerra depois de preenchido e reprograma o que ficou para trás", async () => {
    await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(ids.revit));
    await r.metaId.PATCH(
      req(
        {
          status: "parcial",
          observacao: "Feito considerando o consumo de setembro como a média de todos os meses.",
          planoAcao: "Refazer com o histórico completo do cliente.",
          encaminhamento: "reprogramar",
          reprogramadaPara: "2026-10-19",
        },
        "PATCH",
      ),
      ctxId(ids.orcamento),
    );

    const res = await r.encerrar.POST(req({ justificativaHorario: "Saída antecipada para a vistoria." }), ctxDia(DIA));
    expect(res.status).toBe(200);
    const corpo = await corpoDe(res);
    expect(corpo.dia).toMatchObject({ minutosApontados: 360, minutosJornada: 480, encerramentos: 1 });
    expect(corpo.reprogramadas).toBe(1);
    // Recebem os dois administradores — Rafael e o que o store de
    // desenvolvimento semeia. Tiago e o próprio Paulo, não.
    expect(corpo.avisados).toBe(2);

    const { getNotificacaoStore } = await import("@/lib/notificacoes/store");
    const avisos = await getNotificacaoStore().listPara(RAFAEL.email);
    expect(avisos[0]).toMatchObject({
      tipo: "expediente_encerrado",
      titulo: "Expediente encerrado: Paulo Souza",
      link: `/expediente?usuario=${encodeURIComponent(PAULO.email)}&dia=${DIA}`,
      mensagem: "16/10 · 1 de 2 metas concluídas · 1 parcial · 6h apontadas de 8h de jornada.",
    });
    expect(await getNotificacaoStore().listPara(TIAGO.email)).toEqual([]);
  });

  it("a meta reprogramada aparece pendente e no topo do dia escolhido", async () => {
    await novaMeta("Contato com vendedores", "2026-10-19");
    const { metas } = await corpoDe(await r.lista.GET(get("desde=2026-10-19&ate=2026-10-20")));
    const copia = metas.find((m: { origemId: string }) => m.origemId === ids.orcamento);
    expect(copia).toMatchObject({ status: "pendente", ordem: 0, reprogramadaDe: DIA, reprogramacoes: 1 });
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

  it("reabrir e encerrar de novo move a cópia e avisa como atualização", async () => {
    await r.metaId.PATCH(req({ reprogramadaPara: "2026-10-20" }, "PATCH"), ctxId(ids.orcamento));
    const res = await r.encerrar.POST(req({ justificativaHorario: "Saída antecipada para a vistoria." }), ctxDia(DIA));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).dia.encerramentos).toBe(2);

    const { metas } = await corpoDe(await r.lista.GET(get("desde=2026-10-19&ate=2026-10-21")));
    const copias = metas.filter((m: { origemId: string }) => m.origemId === ids.orcamento);
    expect(copias).toEqual([expect.objectContaining({ dia: "2026-10-20" })]);

    const { getNotificacaoStore } = await import("@/lib/notificacoes/store");
    const avisos = await getNotificacaoStore().listPara(RAFAEL.email);
    expect(avisos[0]?.titulo).toBe("Expediente atualizado: Paulo Souza");
  });

  it("a equipe só é visível a quem acompanha", async () => {
    expect((await r.lista.GET(get("desde=2026-10-16&ate=2026-10-23&usuario=todos"))).status).toBe(403);

    usuarioAtual = RAFAEL;
    const corpo = await corpoDe(await r.lista.GET(get("desde=2026-10-16&ate=2026-10-23&usuario=todos")));
    usuarioAtual = PAULO;
    expect(corpo.participantes).toEqual([PAULO.email]);
    expect(corpo.dias).toHaveLength(1);
    // Jornada padrão: oito horas na sexta, nada no sábado.
    expect(corpo.jornadas[PAULO.email]).toMatchObject({ "2026-10-16": 480, "2026-10-17": 0 });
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

    const { getNotificacaoStore } = await import("@/lib/notificacoes/store");
    const avisos = await getNotificacaoStore().listPara(RAFAEL.email);
    expect(avisos[0]).toMatchObject({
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
    const { getNotificacaoStore } = await import("@/lib/notificacoes/store");
    const avisos = await getNotificacaoStore().listPara(RAFAEL.email);
    expect(avisos[0]).toMatchObject({ titulo: "Planejamento atualizado: Paulo Souza", mensagem: "05/01 a 11/01 · 2 metas em 2 dias." });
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

  // A cópia ainda pendente em que o cronômetro já correu. Antes, reencerrar o
  // dia de origem com outra data a movia, e com a meta concluída a apagava — e
  // as horas ficavam ligadas a uma meta de outro dia, ou a nenhuma.
  it("reencerrar o dia de origem não mexe na cópia que já tem horas", async () => {
    const ORIGEM = "2026-10-06";
    const justificativa = { justificativaHorario: "Dia de vistorias externas." };
    const origem = await novaMeta("Memorial descritivo do SPDA", ORIGEM);
    await r.metaId.PATCH(
      req(
        {
          status: "parcial",
          observacao: "Faltou a planta de cobertura.",
          planoAcao: "Pedir a planta ao cliente.",
          encaminhamento: "reprogramar",
          reprogramadaPara: "2026-10-07",
        },
        "PATCH",
      ),
      ctxId(origem.id),
    );
    expect((await r.encerrar.POST(req(justificativa), ctxDia(ORIGEM))).status).toBe(200);

    const copias = async () => {
      const { metas } = await corpoDe(await r.lista.GET(get("desde=2026-10-06&ate=2026-10-13")));
      return metas.filter((m: { origemId: string }) => m.origemId === origem.id);
    };
    const [copia] = await copias();
    expect(copia).toMatchObject({ dia: "2026-10-07", status: "pendente" });

    const { getTrackerStore } = await import("@/lib/tracker/store");
    await getTrackerStore().create({
      usuarioEmail: PAULO.email, metaId: copia.id, descricao: "", cliente: "", categoria: "", tags: [],
      inicio: "2026-10-07T12:00:00.000Z", fim: "2026-10-07T13:30:00.000Z",
    });

    // Outra data não é aceita: a cópia ficaria no dia 07, e a meta de origem
    // — e o relatório — diriam 08.
    await r.reabrir.POST(req({}), ctxDia(ORIGEM));
    await r.metaId.PATCH(req({ reprogramadaPara: "2026-10-08" }, "PATCH"), ctxId(origem.id));
    const recusado = await r.encerrar.POST(req(justificativa), ctxDia(ORIGEM));
    expect(recusado.status).toBe(422);
    expect((await corpoDe(recusado)).pendencias).toEqual([
      {
        metaId: origem.id,
        mensagem: "A meta “Memorial descritivo do SPDA” já foi trabalhada em 07/10. Mantenha a reprogramação para essa data.",
      },
    ]);
    expect(await copias()).toEqual([expect.objectContaining({ id: copia.id, dia: "2026-10-07" })]);

    await r.metaId.PATCH(req({ reprogramadaPara: "2026-10-07" }, "PATCH"), ctxId(origem.id));
    const res = await r.encerrar.POST(req(justificativa), ctxDia(ORIGEM));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).reprogramadas).toBe(0);
    expect(await copias()).toEqual([expect.objectContaining({ id: copia.id, dia: "2026-10-07" })]);

    await r.reabrir.POST(req({}), ctxDia(ORIGEM));
    await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(origem.id));
    expect((await r.encerrar.POST(req(justificativa), ctxDia(ORIGEM))).status).toBe(200);
    expect(await copias()).toEqual([expect.objectContaining({ id: copia.id, dia: "2026-10-07" })]);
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
    expect((await corpoDe(recusado)).error).toBe(
      "Esta meta tem horas apontadas. Para retirá-la, use Cancelar meta e informe o motivo.",
    );

    await getTrackerStore().update(lancamento.id, { metaId: "" });
    expect((await r.metaId.DELETE(req({}, "DELETE"), ctxId(meta.id))).status).toBe(200);
  });

  // Por último: enquanto corre, o cronômetro de 09/10 alcança o presente e
  // somaria horas a todos os dias seguintes.
  it("não encerra com o cronômetro correndo numa meta do dia", async () => {
    const DIA_CRONOMETRO = "2026-10-09";
    const { getTrackerStore } = await import("@/lib/tracker/store");
    const meta = await novaMeta("Vistoria", DIA_CRONOMETRO);
    await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(meta.id));
    const rodando = await getTrackerStore().create({
      usuarioEmail: PAULO.email, metaId: meta.id, descricao: "Vistoria", cliente: "", categoria: "", tags: [],
      inicio: "2026-10-09T17:00:00.000Z",
    });
    const justificativa = { justificativaHorario: "Vistoria externa à tarde." };
    try {
      const res = await r.encerrar.POST(req(justificativa), ctxDia(DIA_CRONOMETRO));
      expect(res.status).toBe(422);
      expect((await corpoDe(res)).pendencias).toEqual([
        { metaId: meta.id, campo: "cronometro", mensagem: "Pare o cronômetro da meta “Vistoria” antes de encerrar o expediente." },
      ]);
    } finally {
      await getTrackerStore().update(rodando.id, { fim: "2026-10-09T20:00:00.000Z" });
    }
    const res = await r.encerrar.POST(req(justificativa), ctxDia(DIA_CRONOMETRO));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).dia.minutosApontados).toBe(180);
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

describe("excluir meta já reprogramada", () => {
  const justificativa = { justificativaHorario: "Dia de vistorias externas." };
  const metasDe = async (desde: string, ate: string) =>
    (await corpoDe(await r.lista.GET(get(`desde=${desde}&ate=${ate}`)))).metas as { id: string; origemId: string }[];

  /** Meta Parcial reprogramada no encerramento; o dia é reaberto em seguida. */
  async function reprogramada(descricao: string, dia: string, destino: string, ate: string) {
    usuarioAtual = PAULO;
    const origem = await novaMeta(descricao, dia);
    await r.metaId.PATCH(
      req(
        { status: "parcial", observacao: "Faltou material.", planoAcao: "Retomar no dia seguinte.", encaminhamento: "reprogramar", reprogramadaPara: destino },
        "PATCH",
      ),
      ctxId(origem.id),
    );
    expect((await r.encerrar.POST(req(justificativa), ctxDia(dia))).status).toBe(200);
    const copia = (await metasDe(dia, ate)).find((m) => m.origemId === origem.id);
    expect(copia).toBeTruthy();
    await r.reabrir.POST(req({}), ctxDia(dia));
    return { origem, copia: copia! };
  }

  it("a cópia intacta sai junto: nenhuma meta fica órfã em outro dia", async () => {
    // O reencerramento acha as cópias pela origem. Excluída a origem sem elas,
    // a cópia ficava para sempre no dia seguinte, sem ninguém que a removesse.
    const { origem, copia } = await reprogramada("Orçamento lançado em duplicidade", "2026-09-28", "2026-09-29", "2026-10-05");
    const res = await r.metaId.DELETE(req({}, "DELETE"), ctxId(origem.id));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).copiasRemovidas).toBe(1);
    const ids = (await metasDe("2026-09-28", "2026-10-05")).map((m) => m.id);
    expect(ids).not.toContain(origem.id);
    expect(ids).not.toContain(copia.id);
  });

  it("com a cópia já trabalhada, a origem não é excluída", async () => {
    const { origem, copia } = await reprogramada("Memorial da SE", "2026-09-21", "2026-09-22", "2026-09-28");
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
