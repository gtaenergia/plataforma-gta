import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * As alterações no planejamento pelas ROTAS de verdade: o envio forma a
 * referência, a vistoria vai de quarta para quinta, o cliente cancela o
 * orçamento, a meta do plano não é mais excluída, e o encerramento do dia conta
 * tudo isso no aviso — sem aviso novo nem aprovação. O motivo é texto livre e
 * opcional (decisão de 12/2026).
 *
 * Mesmo arranjo do `expediente-rotas.test.ts`: `chdir` para um diretório
 * temporário e só a sessão fingida. O relógio (`Date`) é congelado em cada
 * passo, em semanas de 2099: a janela de montagem depende de "hoje", e o teste
 * não pode vencer com o calendário.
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
vi.mock("@/lib/rbac/resolve", () => ({
  temPermissao: async (u: { role: string }) => u.role === "admin",
  permissoesDoUsuario: async () => new Set<string>(),
}));

type Rotas = {
  lista: typeof import("@/app/api/expediente/route");
  metas: typeof import("@/app/api/expediente/metas/route");
  metaId: typeof import("@/app/api/expediente/metas/[id]/route");
  alteracao: typeof import("@/app/api/expediente/metas/[id]/alteracao/route");
  encerrar: typeof import("@/app/api/expediente/dias/[dia]/encerrar/route");
  reabrir: typeof import("@/app/api/expediente/dias/[dia]/reabrir/route");
  enviarSemana: typeof import("@/app/api/expediente/semanas/[semana]/enviar/route");
  lancamento: typeof import("@/app/api/tracker/[id]/route");
};
let r: Rotas;
let cwdOriginal: string;
let tmp: string;

const req = (corpo: unknown, metodo = "POST") =>
  new Request("http://localhost/api/expediente", { method: metodo, body: JSON.stringify(corpo) });
const get = (qs: string) => new Request(`http://localhost/api/expediente?${qs}`);
const ctxId = (id: string) => ({ params: Promise.resolve({ id }) });
const ctxDia = (dia: string) => ({ params: Promise.resolve({ dia }) });
const ctxSemana = (semana: string) => ({ params: Promise.resolve({ semana }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

async function expediente() {
  return (await import("@/lib/expediente/store")).getExpedienteStore();
}
async function tracker() {
  return (await import("@/lib/tracker/store")).getTrackerStore();
}

/** Congela só o relógio (`Date`), como no `tracker-rotas.test.ts`. */
async function noInstante<T>(iso: string, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

async function novaMeta(descricao: string, dia: string) {
  const res = await r.metas.POST(req({ dia, descricao }));
  expect(res.status).toBe(201);
  return (await corpoDe(res)).meta as { id: string; ordem: number };
}

const alterar = (id: string, corpo: unknown) => r.alteracao.POST(req(corpo), ctxId(id));
const recusa = async (res: Response) => ({ status: res.status, error: (await corpoDe(res)).error });

async function avisosDe(email: string) {
  return (await import("@/lib/notificacoes/store")).getNotificacaoStore().listPara(email);
}

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "expediente-alteracoes-"));
  process.chdir(tmp);

  r = {
    lista: await import("@/app/api/expediente/route"),
    metas: await import("@/app/api/expediente/metas/route"),
    metaId: await import("@/app/api/expediente/metas/[id]/route"),
    alteracao: await import("@/app/api/expediente/metas/[id]/alteracao/route"),
    encerrar: await import("@/app/api/expediente/dias/[dia]/encerrar/route"),
    reabrir: await import("@/app/api/expediente/dias/[dia]/reabrir/route"),
    enviarSemana: await import("@/app/api/expediente/semanas/[semana]/enviar/route"),
    lancamento: await import("@/app/api/tracker/[id]/route"),
  };

  const { users } = await import("@/lib/users/store");
  const store = await users();
  for (const u of [PAULO, RAFAEL, TIAGO]) {
    await store.create({
      email: u.email, name: u.name, passwordHash: "x", role: u.role as "admin" | "member", comercial: false,
      mustChangePassword: false, active: true,
    });
  }
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

// Semana de 05/01/2099 (segunda) a 11/01. São Paulo em UTC−3.
const SEG = "2099-01-05";
const TER = "2099-01-06";
const QUA = "2099-01-07";
const QUI = "2099-01-08";
const SEX = "2099-01-09";
const SEG_8H = "2099-01-05T11:00:00.000Z";
const SEG_17H = "2099-01-05T20:00:00.000Z";
const TER_8H = "2099-01-06T11:00:00.000Z";
const QUA_7H = "2099-01-07T10:00:00.000Z";
const QUA_9H = "2099-01-07T12:00:00.000Z";
const QUA_19H = "2099-01-07T22:00:00.000Z";

describe("Semana com o planejamento enviado na segunda", () => {
  const ids: Record<string, string> = {};
  const semana = async () => (await expediente()).getSemana(PAULO.email, SEG);

  it("o envio forma a referência", async () => {
    await noInstante(SEG_8H, async () => {
      ids.memorial = (await novaMeta("Memorial descritivo do SPDA", SEG)).id;
      ids.terca = (await novaMeta("Levantamento em campo", TER)).id;
      ids.croqui = (await novaMeta("Croqui da cobertura", TER)).id;
      ids.vistoria = (await novaMeta("Vistoria na Escola Horizonte", QUA)).id;
      ids.visita = (await novaMeta("Visita técnica", QUA)).id;
      ids.comHoras = (await novaMeta("Orçamento das luminárias", QUA)).id;
      ids.relatorio = (await novaMeta("Relatório da vistoria", QUI)).id;
      ids.orcamento = (await novaMeta("Orçamento solar", SEX)).id;

      const corpo = await corpoDe(await r.enviarSemana.POST(req({}), ctxSemana(SEG)));
      expect(corpo.plano).toMatchObject({ envios: 1, metas: 8, referenciaEm: SEG_8H });
      expect(corpo.plano.itens.map((i: { metaId: string }) => i.metaId)).toEqual([
        ids.memorial, ids.terca, ids.croqui, ids.vistoria, ids.visita, ids.comHoras, ids.relatorio, ids.orcamento,
      ]);
      expect(corpo.diferencas).toBeNull();
    });
  });

  it("encerrar a segunda com a meta pendente não cria cópia nem mexe na referência", async () => {
    await noInstante(SEG_17H, async () => {
      const res = await r.encerrar.POST(req({}), ctxDia(SEG));
      expect(res.status).toBe(200);
    });
    expect(await (await expediente()).listCopias([ids.memorial])).toEqual([]);
    const itens = (await semana())?.itens ?? [];
    expect(itens).toHaveLength(8);
    expect(itens).toContainEqual(expect.objectContaining({ metaId: ids.memorial, dia: SEG }));
  });

  it("mudar de dia sem motivo: mantém o id, vai para o fim do dia de destino e grava o registro", async () => {
    await noInstante(TER_8H, async () => {
      // Referência fixa desde terça, e mesmo assim o motivo é opcional.
      const res = await alterar(ids.croqui, { acao: "mudar_dia", dia: QUI, detalhe: "Aguardando a planta." });
      expect(res.status).toBe(200);
      const { meta, alteracao } = await corpoDe(res);
      expect(meta).toMatchObject({ id: ids.croqui, dia: QUI, ordem: 2, reprogramacoes: 0, status: "pendente" });
      expect(alteracao).toMatchObject({
        metaId: ids.croqui, tipo: "mudanca_dia", diaDe: TER, diaPara: QUI, motivo: "", detalhe: "Aguardando a planta.", noPlano: true,
      });

      const corpo = await corpoDe(await r.lista.GET(get(`desde=${SEG}&ate=2099-01-12`)));
      expect(corpo.alteracoes).toEqual([expect.objectContaining({ metaId: ids.croqui, diaPara: QUI })]);
      // A referência fixa não acompanha: ela é o planejado.
      expect(corpo.semanas[0].itens).toContainEqual(expect.objectContaining({ metaId: ids.croqui, dia: TER }));
    });
  });

  it("recusa quem não é o dono, dia encerrado, data anterior a hoje, dia que passou, destino encerrado, meta com horas e meta não pendente", async () => {
    await noInstante(QUA_7H, async () => {
      const store = await expediente();
      const fechar = (dia: string, encerradoEm: string) =>
        store.salvarDia({
          usuarioEmail: PAULO.email, dia, encerradoEm, encerramentos: 1, justificativaHorario: "", minutosApontados: 0, minutosJornada: 0,
        });

      usuarioAtual = TIAGO;
      try {
        expect((await alterar(ids.vistoria, { acao: "mudar_dia", dia: QUI })).status).toBe(403);
      } finally {
        usuarioAtual = PAULO;
      }

      expect(await recusa(await alterar(ids.vistoria, { acao: "mudar_dia", dia: TER }))).toEqual({
        status: 422, error: "A nova data não pode ser anterior a hoje.",
      });
      expect(await recusa(await alterar(ids.terca, { acao: "mudar_dia", dia: QUI }))).toEqual({
        status: 409,
        error: "Metas de dias que já passaram não mudam de dia. Para continuar a meta em outros dias, estenda o período dela.",
      });
      expect(await recusa(await alterar(ids.vistoria, { acao: "mudar_dia", dia: QUA }))).toEqual({
        status: 422, error: "Escolha uma data diferente da atual.",
      });

      await fechar(SEX, "2099-01-07T09:00:00.000Z");
      try {
        expect(await recusa(await alterar(ids.vistoria, { acao: "mudar_dia", dia: SEX }))).toEqual({
          status: 409, error: "O dia 09/01 já foi encerrado. Escolha outra data.",
        });
      } finally {
        await fechar(SEX, "");
      }

      await fechar(QUI, "2099-01-07T09:00:00.000Z");
      try {
        expect(await recusa(await alterar(ids.relatorio, { acao: "mudar_dia", dia: SEX }))).toEqual({
          status: 409, error: "Este dia já foi encerrado. Reabra o expediente para alterar as metas.",
        });
      } finally {
        await fechar(QUI, "");
      }

      await (await tracker()).create({
        usuarioEmail: PAULO.email, metaId: ids.comHoras, descricao: "Orçamento das luminárias", cliente: "", categoria: "", tags: [],
        inicio: "2099-01-07T10:00:00.000Z", fim: "2099-01-07T11:00:00.000Z",
      });
      expect(await recusa(await alterar(ids.comHoras, { acao: "mudar_dia", dia: QUI }))).toEqual({
        status: 409, error: "Esta meta já tem horas apontadas e não muda de dia. Para continuar em outros dias, estenda o período dela.",
      });

      await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(ids.relatorio));
      expect(await recusa(await alterar(ids.relatorio, { acao: "mudar_dia", dia: SEX }))).toEqual({
        status: 409, error: "Somente metas pendentes podem mudar de dia ou ser canceladas.",
      });
      await r.metaId.PATCH(req({ status: "pendente" }, "PATCH"), ctxId(ids.relatorio));

      // Nenhuma recusa deixou registro.
      expect(await store.listAlteracoesDasMetas([ids.vistoria, ids.terca, ids.comHoras, ids.relatorio])).toEqual([]);
    });
  });

  it("ir e voltar ao dia planejado: o motivo, quando há, é o texto digitado", async () => {
    await noInstante(QUA_7H, async () => {
      const ida = await alterar(ids.vistoria, { acao: "mudar_dia", dia: QUI, detalhe: "Chuva forte desde as 6h." });
      expect(ida.status).toBe(200);
      expect((await corpoDe(ida)).alteracao).toMatchObject({ motivo: "", detalhe: "Chuva forte desde as 6h." });
      expect((await alterar(ids.vistoria, { acao: "mudar_dia", dia: SEX })).status).toBe(200);
      const volta = await alterar(ids.vistoria, { acao: "mudar_dia", dia: QUA });
      expect(volta.status).toBe(200);
      expect((await corpoDe(volta)).alteracao).toMatchObject({ diaDe: SEX, diaPara: QUA, motivo: "", detalhe: "", noPlano: true });
    });
  });

  it("cancelar não exige motivo, e reativar volta a pendente sem apagar o registro", async () => {
    await noInstante(QUA_9H, async () => {
      const semMotivo = await alterar(ids.orcamento, { acao: "cancelar" });
      expect(semMotivo.status).toBe(200);
      expect((await corpoDe(semMotivo)).meta).toMatchObject({ status: "cancelada", motivo: "", observacao: "" });
      expect((await alterar(ids.orcamento, { acao: "reativar" })).status).toBe(200);

      await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(ids.relatorio));
      expect(await recusa(await alterar(ids.relatorio, { acao: "cancelar", motivo: "cliente" }))).toEqual({
        status: 409, error: "Somente metas pendentes podem mudar de dia ou ser canceladas.",
      });
      await r.metaId.PATCH(req({ status: "pendente" }, "PATCH"), ctxId(ids.relatorio));

      const res = await alterar(ids.orcamento, { acao: "cancelar", detalhe: "Pedido do gestor do contrato." });
      expect(res.status).toBe(200);
      expect((await corpoDe(res)).meta).toMatchObject({ status: "cancelada", motivo: "", observacao: "Pedido do gestor do contrato." });

      expect(await recusa(await r.metaId.PATCH(req({ descricao: "Outra" }, "PATCH"), ctxId(ids.orcamento)))).toEqual({
        status: 409, error: "Reative a meta para alterá-la.",
      });
      expect(await recusa(await alterar(ids.relatorio, { acao: "reativar" }))).toEqual({
        status: 409, error: "Somente metas canceladas podem ser reativadas.",
      });

      const reativada = await corpoDe(await alterar(ids.orcamento, { acao: "reativar" }));
      expect(reativada.meta).toMatchObject({ status: "pendente", motivo: "", observacao: "" });
      const registros = await (await expediente()).listAlteracoesDasMetas([ids.orcamento]);
      expect(registros.map((a) => [a.tipo, a.motivo, a.detalhe])).toEqual([
        ["cancelamento", "", ""],
        ["reativacao", "", ""],
        ["cancelamento", "", "Pedido do gestor do contrato."],
        ["reativacao", "", ""],
      ]);

      // Para o encerramento de quarta: uma cancelada do dia e uma meta de outro dia remanejada hoje.
      expect((await alterar(ids.visita, { acao: "cancelar", detalhe: "Cliente sem acesso à subestação." })).status).toBe(200);
      expect((await alterar(ids.relatorio, { acao: "mudar_dia", dia: SEX })).status).toBe(200);
    });
  });

  it("a meta do plano e a com horas não são excluídas; a não planejada sem horas, sim", async () => {
    await noInstante(QUA_9H, async () => {
      expect(await recusa(await r.metaId.DELETE(req({}, "DELETE"), ctxId(ids.vistoria)))).toEqual({
        status: 409, error: "Esta meta faz parte do planejamento enviado. Use Cancelar meta.",
      });

      ids.atendimento = (await novaMeta("Atendimento urgente na obra", QUA)).id;
      ids.ligacao = (await novaMeta("Ligação para o cliente", SEX)).id;
      await (await tracker()).create({
        usuarioEmail: PAULO.email, metaId: ids.ligacao, descricao: "Ligação", cliente: "", categoria: "", tags: [],
        inicio: "2099-01-09T12:00:00.000Z", fim: "2099-01-09T12:20:00.000Z",
      });
      expect(await recusa(await r.metaId.DELETE(req({}, "DELETE"), ctxId(ids.ligacao)))).toEqual({
        status: 409, error: "Esta meta tem horas apontadas. Para retirá-la, use Cancelar meta.",
      });

      const duplicada = await novaMeta("Ligação para o cliente", SEX);
      expect((await r.metaId.DELETE(req({}, "DELETE"), ctxId(duplicada.id))).status).toBe(200);

      // A tarefa da meta com horas não troca: as horas ficariam com a antiga.
      expect(await recusa(await r.metaId.PATCH(req({ tarefaId: "outra-tarefa" }, "PATCH"), ctxId(ids.comHoras)))).toEqual({
        status: 409, error: "Esta meta tem horas apontadas. A tarefa dela não pode ser trocada.",
      });

      // A referência fixa não mudou com nada disso.
      expect((await semana())?.itens).toHaveLength(8);
    });
  });

  it("o reenvio depois da janela mantém a referência e diz o que mudou desde o envio", async () => {
    await noInstante(QUA_9H, async () => {
      const antes = await semana();
      const corpo = await corpoDe(await r.enviarSemana.POST(req({}), ctxSemana(SEG)));
      expect(corpo.plano).toMatchObject({ envios: 2, metas: 9, referenciaEm: SEG_8H, itens: antes?.itens });
      expect(corpo.diferencas.canceladas).toHaveLength(1);
      // O relatório e o croqui, que foi de terça para quinta.
      expect(corpo.diferencas.remanejadas.map((x: { item: { metaId: string } }) => x.item.metaId).sort()).toEqual(
        [ids.croqui, ids.relatorio].sort(),
      );
      expect(corpo.diferencas.naoPlanejadas.map((m: { id: string }) => m.id).sort()).toEqual([ids.atendimento, ids.ligacao].sort());

      const aviso = (await avisosDe(RAFAEL.email)).find((a) => a.tipo === "expediente_planejamento");
      expect(aviso).toMatchObject({
        titulo: "Planejamento atualizado: Paulo Souza",
        mensagem: "05/01 a 11/01 · 9 metas em 5 dias · Desde o envio: 1 cancelada, 2 remanejadas e 2 não planejadas.",
      });
    });
  });

  it("a cancelada não bloqueia o encerramento, e o aviso traz as partes novas", async () => {
    await noInstante(QUA_19H, async () => {
      for (const id of [ids.vistoria, ids.comHoras, ids.atendimento]) {
        await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(id));
      }
      const res = await r.encerrar.POST(req({}), ctxDia(QUA));
      expect(res.status).toBe(200);

      const aviso = (await avisosDe(RAFAEL.email)).find((a) => a.tipo === "expediente_encerrado" && a.mensagem.startsWith("07/01"));
      // A vistoria foi e voltou hoje, e a visita foi cancelada — as duas são do
      // próprio dia. A alteração contada é a do relatório, de quinta.
      expect(aviso?.mensagem).toBe(
        "07/01 · 3 de 3 metas concluídas · 1 cancelada · 1 alteração no planejamento · 1 não planejada · 1h apontadas.",
      );
    });
  });
});

describe("Envio no meio da semana e semana legada", () => {
  it("o primeiro envio forma a referência só com os dias de hoje em diante, e o reenvio na janela a refaz", async () => {
    const quarta = "2099-01-14T13:00:00.000Z";
    const ids: Record<string, string> = {};
    await noInstante(quarta, async () => {
      ids.segunda = (await novaMeta("Reunião de alinhamento", "2099-01-12")).id;
      ids.quinta = (await novaMeta("Vistoria no Galpão Norte", "2099-01-15")).id;
      const corpo = await corpoDe(await r.enviarSemana.POST(req({}), ctxSemana("2099-01-12")));
      expect(corpo.plano.referenciaEm).toBe(quarta);
      expect(corpo.plano.itens.map((i: { metaId: string }) => i.metaId)).toEqual([ids.quinta]);
    });

    await noInstante("2099-01-14T20:00:00.000Z", async () => {
      // Gravada direto no store, sem passar pela rota que acompanha a referência:
      // só o reenvio a traz.
      const store = await expediente();
      const sexta = await store.createMeta({
        usuarioEmail: PAULO.email, dia: "2099-01-16", ordem: 1, descricao: "Relatório", tarefaId: "", status: "pendente", observacao: "",
        motivo: "", planoAcao: "", encaminhamento: "", reprogramadaPara: "", origemId: "", reprogramadaDe: "", reprogramacoes: 0,
      });
      const corpo = await corpoDe(await r.enviarSemana.POST(req({}), ctxSemana("2099-01-12")));
      expect(corpo.plano).toMatchObject({ envios: 2, referenciaEm: quarta });
      expect(corpo.plano.itens.map((i: { metaId: string }) => i.metaId)).toEqual([ids.quinta, sexta.id]);
      expect(corpo.diferencas).toBeNull();

      // Dentro da janela, a exclusão é livre e a referência é refeita sem a meta.
      expect((await r.metaId.DELETE(req({}, "DELETE"), ctxId(sexta.id))).status).toBe(200);
      expect((await store.getSemana(PAULO.email, "2099-01-12"))?.itens.map((i) => i.metaId)).toEqual([ids.quinta]);
    });
  });

  it("a semana enviada antes desta versão forma a referência no primeiro reenvio", async () => {
    const SEMANA = "2099-01-19";
    await noInstante("2099-01-21T12:00:00.000Z", async () => {
      const store = await expediente();
      const base = {
        usuarioEmail: PAULO.email, ordem: 1, tarefaId: "", status: "pendente" as const, observacao: "", motivo: "" as const,
        planoAcao: "", encaminhamento: "" as const, reprogramadaPara: "", origemId: "", reprogramadaDe: "", reprogramacoes: 0,
      };
      await store.createMeta({ ...base, dia: "2099-01-20", descricao: "Terça" });
      const quinta = await store.createMeta({ ...base, dia: "2099-01-22", descricao: "Quinta" });
      await store.salvarSemana({
        usuarioEmail: PAULO.email, semana: SEMANA, enviadoEm: "2099-01-19T11:00:00.000Z", envios: 1, metas: 2, itens: [], referenciaEm: "",
      });

      // Os registros gravados antes desta versão não têm os campos novos.
      const arquivo = path.join(tmp, "data", "expediente.json");
      const dados = JSON.parse(fs.readFileSync(arquivo, "utf8"));
      for (const m of dados.metas) if (m.dia >= "2099-01-19") delete m.motivo;
      for (const s of dados.semanas) if (s.semana === SEMANA) {
        delete s.itens;
        delete s.referenciaEm;
      }
      delete dados.alteracoes;
      fs.writeFileSync(arquivo, JSON.stringify(dados), "utf8");

      const lidas = await corpoDe(await r.lista.GET(get(`desde=${SEMANA}&ate=2099-01-26`)));
      expect(lidas.metas.every((m: { motivo: string }) => m.motivo === "")).toBe(true);
      expect(lidas.semanas[0]).toMatchObject({ itens: [], referenciaEm: "" });
      expect(lidas.alteracoes).toEqual([]);

      const corpo = await corpoDe(await r.enviarSemana.POST(req({}), ctxSemana(SEMANA)));
      expect(corpo.plano).toMatchObject({ envios: 2, referenciaEm: "2099-01-21T12:00:00.000Z" });
      expect(corpo.plano.itens.map((i: { metaId: string }) => i.metaId)).toEqual([quinta.id]);
    });
  });
});

describe("A continuação de uma meta planejada e o cronômetro", () => {
  // Semana de 02/02/2099 (segunda) a 08/02.
  const SEG2 = "2099-02-02";
  const TER2 = "2099-02-03";
  const QUA2 = "2099-02-04";
  const QUI2 = "2099-02-05";
  const SEX2 = "2099-02-06";
  const PROXIMA_SEG = "2099-02-09";
  const ids: Record<string, string> = {};

  it("a meta planejada que não terminou continua pelo período: nada de cópia em outro dia", async () => {
    await noInstante("2099-02-02T11:00:00.000Z", async () => {
      ids.laudo = (await novaMeta("Laudo do SPDA", TER2)).id;
      ids.vistoria = (await novaMeta("Vistoria na obra", QUA2)).id;
      ids.relatorio = (await novaMeta("Relatório final", QUI2)).id;
      ids.materiais = (await novaMeta("Lista de materiais", QUI2)).id;
      expect((await r.enviarSemana.POST(req({}), ctxSemana(SEG2))).status).toBe(200);
    });
    // Terça, 18h: o laudo não terminou e passa a ir até quarta.
    await noInstante("2099-02-03T21:00:00.000Z", async () => {
      const estendida = await r.metaId.PATCH(req({ diaFim: QUA2 }, "PATCH"), ctxId(ids.laudo));
      expect((await corpoDe(estendida)).meta).toMatchObject({ dia: TER2, diaFim: QUA2, status: "pendente" });
      expect((await r.encerrar.POST(req({}), ctxDia(TER2))).status).toBe(200);
      const aviso = (await avisosDe(RAFAEL.email)).find((a) => a.tipo === "expediente_encerrado" && a.mensagem.startsWith("03/02"));
      expect(aviso?.mensagem).toBe("03/02 · 1 em andamento (vários dias) · 0min apontadas.");
    });
    expect(await (await expediente()).listCopias([ids.laudo])).toEqual([]);

    await noInstante("2099-02-04T11:00:00.000Z", async () => {
      // Com a terça encerrada, a meta segue editável: o último dia está aberto.
      expect(await recusa(await r.metaId.DELETE(req({}, "DELETE"), ctxId(ids.laudo)))).toEqual({
        status: 409, error: "Esta meta faz parte do planejamento enviado. Use Cancelar meta.",
      });
      expect(await recusa(await alterar(ids.laudo, { acao: "mudar_dia", dia: PROXIMA_SEG }))).toEqual({
        status: 409,
        error: "Metas de dias que já passaram não mudam de dia. Para continuar a meta em outros dias, estenda o período dela.",
      });
      // Uma meta de outro dia vai para a semana seguinte: conta no aviso de hoje.
      const res = await alterar(ids.materiais, { acao: "mudar_dia", dia: PROXIMA_SEG, detalhe: "Aguardando o fornecedor." });
      expect(res.status).toBe(200);
      expect((await corpoDe(res)).alteracao).toMatchObject({ diaDe: QUI2, diaPara: PROXIMA_SEG, motivo: "", noPlano: true });
    });
  });

  it("a meta com o cronômetro correndo nela não é cancelada", async () => {
    await noInstante("2099-02-04T12:30:00.000Z", async () => {
      const lancamentos = await tracker();
      const rodando = await lancamentos.create({
        usuarioEmail: PAULO.email, metaId: ids.vistoria, descricao: "Vistoria na obra", cliente: "", categoria: "", tags: [],
        inicio: "2099-02-04T12:00:00.000Z",
      });
      ids.lancamento = rodando.id;
      expect(await recusa(await alterar(ids.vistoria, { acao: "cancelar" }))).toEqual({
        status: 409, error: "Pare o cronômetro desta meta antes de cancelá-la.",
      });
      expect(await (await expediente()).listAlteracoesDasMetas([ids.vistoria])).toEqual([]);

      await lancamentos.update(rodando.id, { fim: "2099-02-04T12:30:00.000Z" });
      expect((await alterar(ids.vistoria, { acao: "cancelar", detalhe: "O cliente desmarcou." })).status).toBe(200);
    });
  });

  it("corrigir o início das horas apontadas antes do cancelamento não exige desvinculá-las", async () => {
    await noInstante("2099-02-04T13:00:00.000Z", async () => {
      const res = await r.lancamento.PATCH(req({ inicio: "2099-02-04T11:45:00.000Z" }, "PATCH"), ctxId(ids.lancamento));
      expect(res.status).toBe(200);
      expect((await corpoDe(res)).entrada).toMatchObject({ metaId: ids.vistoria, inicio: "2099-02-04T11:45:00.000Z" });

      // Ligar horas novas à cancelada continua recusado.
      const avulso = await (await tracker()).create({
        usuarioEmail: PAULO.email, descricao: "Deslocamento", cliente: "", categoria: "", tags: [],
        inicio: "2099-02-04T13:00:00.000Z", fim: "2099-02-04T13:20:00.000Z",
      });
      expect(await recusa(await r.lancamento.PATCH(req({ metaId: ids.vistoria }, "PATCH"), ctxId(avulso.id)))).toEqual({
        status: 409, error: "Esta meta foi cancelada.",
      });
    });
  });

  it("no último dia a meta de vários dias conta como as outras; a que voltou ao dia planejado não conta como alteração", async () => {
    await noInstante("2099-02-04T12:00:00.000Z", async () => {
      expect((await alterar(ids.relatorio, { acao: "mudar_dia", dia: SEX2 })).status).toBe(200);
      expect((await alterar(ids.relatorio, { acao: "mudar_dia", dia: QUI2 })).status).toBe(200);
    });
    await noInstante("2099-02-04T22:00:00.000Z", async () => {
      await r.metaId.PATCH(req({ status: "completo" }, "PATCH"), ctxId(ids.laudo));
      expect((await r.encerrar.POST(req({}), ctxDia(QUA2))).status).toBe(200);
      const aviso = (await avisosDe(RAFAEL.email)).find((a) => a.tipo === "expediente_encerrado" && a.mensagem.startsWith("04/02"));
      // O laudo (de terça a quarta) foi concluído hoje; a vistoria foi cancelada
      // no próprio dia; a lista de materiais saiu de quinta para a semana
      // seguinte. O relatório foi e voltou: está onde foi planejado.
      expect(aviso?.mensagem).toBe(
        "04/02 · 1 de 1 meta concluída · 1 cancelada · 1 alteração no planejamento · 1h 5min apontadas.",
      );
    });
  });
});

describe("Meta de vários dias muda de dia inteira", () => {
  // Semana de 16/02/2099 (segunda) a 22/02. Nunca enviada: muda livremente.
  it("o período anda junto, e o novo último dia não pode estar encerrado", async () => {
    await noInstante("2099-02-16T11:00:00.000Z", async () => {
      const criada = await r.metas.POST(req({ dia: "2099-02-17", diaFim: "2099-02-18", descricao: "Projeto do quadro geral" }));
      expect(criada.status).toBe(201);
      const { id } = (await corpoDe(criada)).meta;

      const res = await alterar(id, { acao: "mudar_dia", dia: "2099-02-19" });
      expect(res.status).toBe(200);
      expect((await corpoDe(res)).meta).toMatchObject({ dia: "2099-02-19", diaFim: "2099-02-20" });

      await (await expediente()).salvarDia({
        usuarioEmail: PAULO.email, dia: "2099-02-21", encerradoEm: "2099-02-16T11:00:00.000Z", encerramentos: 1,
        justificativaHorario: "", minutosApontados: 0, minutosJornada: 0,
      });
      expect(await recusa(await alterar(id, { acao: "mudar_dia", dia: "2099-02-20" }))).toEqual({
        status: 409, error: "O dia 21/02 já foi encerrado. Escolha outra data.",
      });
    });
  });
});
