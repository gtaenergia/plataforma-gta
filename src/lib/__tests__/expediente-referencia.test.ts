import { describe, expect, it, vi } from "vitest";
import { acoesDaMeta, proximoDiaComJornada } from "@/components/tracker/comum";
import {
  alteracoesEmOutrosDias,
  antecedencia,
  compararComReferencia,
  cumprimentoDoPlanejado,
  demandasDaSemana,
  diaPlanejado,
  fimDaMontagem,
  fotografarSemana,
  levadasDoDia,
  metaProtegida,
  naoPlanejada,
  origensNaSemana,
  planejarReprogramacoes,
  referenciaFixa,
  resumirMetas,
  situacaoNoPlano,
  textoNotificacao,
  textoPlanejado,
  textoPlanejamento,
  textoResumo,
  validarEncerramento,
} from "../expediente/regras";
import { sincronizarReferencia } from "../expediente/referencia";
import type { ExpedienteStore } from "../expediente/store";
import {
  aceitaMotivo,
  alteracaoMetaSchema,
  motivosPara,
  updateMetaSchema,
  type AlteracaoPlano,
  type ItemPlano,
  type Meta,
  type PlanoSemana,
  type StatusMeta,
} from "../expediente/types";

/**
 * As regras do pedido de força maior: a referência do planejamento (o que foi
 * planejado), o registro de alterações e o cumprimento do planejado. A semana
 * dos exemplos é a de 19/10/2026; a chuva que leva a vistoria de quinta para
 * sexta é o caso que originou o pedido.
 */

const meta = (over: Partial<Meta> = {}): Meta => ({
  id: "m1",
  usuarioEmail: "paulo@gta.com",
  dia: "2026-10-20",
  ordem: 1,
  descricao: "Vistoria na Escola Horizonte",
  tarefaId: "",
  status: "pendente",
  observacao: "",
  motivo: "",
  planoAcao: "",
  encaminhamento: "",
  reprogramadaPara: "",
  origemId: "",
  reprogramadaDe: "",
  reprogramacoes: 0,
  criadoEm: "2026-10-19T10:00:00.000Z",
  atualizadoEm: "2026-10-19T10:00:00.000Z",
  ...over,
});

const item = (metaId: string, dia: string, over: Partial<ItemPlano> = {}): ItemPlano => ({
  metaId, dia, descricao: `Meta ${metaId}`, tarefaId: "", ...over,
});

let seq = 0;
const registro = (over: Partial<AlteracaoPlano> = {}): AlteracaoPlano => ({
  id: `a${++seq}`,
  usuarioEmail: "paulo@gta.com",
  metaId: "m1",
  tipo: "mudanca_dia",
  diaDe: "2026-10-22",
  diaPara: "2026-10-23",
  descricao: "Vistoria na Escola Horizonte",
  motivo: "clima",
  detalhe: "",
  noPlano: true,
  criadoEm: "2026-10-22T10:00:00.000Z",
  ...over,
});

/** Enviado na segunda, 19/10, às 8h de São Paulo: fixa a partir de terça. */
const plano = (itens: ItemPlano[], over: Partial<PlanoSemana> = {}): PlanoSemana => ({
  usuarioEmail: "paulo@gta.com",
  semana: "2026-10-19",
  enviadoEm: "2026-10-19T11:00:00.000Z",
  envios: 1,
  metas: itens.length,
  itens,
  referenciaEm: "2026-10-19T11:00:00.000Z",
  atualizadoEm: "2026-10-19T11:00:00.000Z",
  ...over,
});

describe("janela de montagem", () => {
  const SEMANA = "2026-10-19";
  const envio = (referenciaEm: string) => ({ semana: SEMANA, referenciaEm });

  it("envio na segunda às 8h fixa a partir de terça", () => {
    const p = envio("2026-10-19T11:00:00.000Z");
    expect(fimDaMontagem(p)).toBe("2026-10-19");
    expect(referenciaFixa(p, "2026-10-19")).toBe(false);
    expect(referenciaFixa(p, "2026-10-20")).toBe(true);
  });

  it("envio na sexta anterior fixa a partir de terça", () => {
    const p = envio("2026-10-16T18:00:00.000Z");
    expect(fimDaMontagem(p)).toBe("2026-10-19");
    expect(referenciaFixa(p, "2026-10-17")).toBe(false);
    expect(referenciaFixa(p, "2026-10-19")).toBe(false);
    expect(referenciaFixa(p, "2026-10-20")).toBe(true);
  });

  it("envio na quarta fixa a partir de quinta", () => {
    const p = envio("2026-10-21T13:00:00.000Z");
    expect(fimDaMontagem(p)).toBe("2026-10-21");
    expect(referenciaFixa(p, "2026-10-21")).toBe(false);
    expect(referenciaFixa(p, "2026-10-22")).toBe(true);
  });

  it("envio às 22h30 de segunda em São Paulo (01h30 UTC de terça) ainda vale como segunda", () => {
    const p = envio("2026-10-20T01:30:00.000Z");
    expect(fimDaMontagem(p)).toBe("2026-10-19");
    expect(referenciaFixa(p, "2026-10-20")).toBe(true);
  });

  it("semana sem referência nunca fixa", () => {
    expect(referenciaFixa(envio(""), "2099-01-01")).toBe(false);
    expect(referenciaFixa(null, "2099-01-01")).toBe(false);
  });
});

describe("fotografarSemana", () => {
  it("deixa de fora os dias anteriores a hoje e as canceladas, e inclui as herdadas", () => {
    const itens = fotografarSemana(
      [
        meta({ id: "ontem", dia: "2026-10-20" }),
        meta({ id: "sexta", dia: "2026-10-23", tarefaId: "t1", descricao: "Relatório da vistoria" }),
        meta({ id: "cancelada", dia: "2026-10-22", status: "cancelada", motivo: "cliente" }),
        meta({ id: "herdada", dia: "2026-10-22", ordem: 0, origemId: "ontem", reprogramadaDe: "2026-10-20" }),
        meta({ id: "hoje", dia: "2026-10-21", status: "completo" }),
      ],
      "2026-10-21",
    );
    expect(itens).toEqual([
      { metaId: "hoje", dia: "2026-10-21", descricao: "Vistoria na Escola Horizonte", tarefaId: "" },
      { metaId: "herdada", dia: "2026-10-22", descricao: "Vistoria na Escola Horizonte", tarefaId: "" },
      { metaId: "sexta", dia: "2026-10-23", descricao: "Relatório da vistoria", tarefaId: "t1" },
    ]);
  });

  it("deixa de fora a cópia cuja origem também é fotografada: é a mesma demanda", () => {
    // Enviado na segunda às 8h; às 18h, o memorial fica parcial e é reprogramado
    // para terça, e a cópia de terça, para quarta (o reencerramento de terça).
    const metas = [
      meta({ id: "memorial", dia: "2026-10-19", status: "parcial", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-20" }),
      meta({ id: "copia", dia: "2026-10-20", ordem: 0, origemId: "memorial", reprogramadaDe: "2026-10-19" }),
      meta({ id: "copia-da-copia", dia: "2026-10-21", ordem: 0, origemId: "copia", reprogramadaDe: "2026-10-20" }),
      meta({ id: "laudo", dia: "2026-10-21" }),
    ];
    expect(fotografarSemana(metas, "2026-10-19").map((i) => i.metaId)).toEqual(["memorial", "laudo"]);
    // Enviado na terça: a origem ficou antes de hoje, e a cópia é a herdada.
    expect(fotografarSemana(metas, "2026-10-20").map((i) => i.metaId)).toEqual(["copia", "laudo"]);
    expect(origensNaSemana(metas[2], metas)).toEqual(["copia", "memorial"]);
    // A origem de outra semana não está entre as metas: a cadeia para ali.
    expect(origensNaSemana(meta({ origemId: "da-semana-anterior" }), metas)).toEqual([]);
  });
});

describe("sincronizarReferencia", () => {
  it("a falha ao refazer a referência não vira erro sobre o que já foi gravado", async () => {
    const store = { getSemana: async () => { throw new Error("Conexão perdida."); } } as unknown as ExpedienteStore;
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(sincronizarReferencia(store, "paulo@gta.com", "2026-10-19", "2026-10-19")).resolves.toBeUndefined();
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });
});

describe("não planejada e meta protegida", () => {
  const p = plano([item("planejada", "2026-10-22")]);
  const QUINTA = "2026-10-22";

  it("meta fora da referência fixa é não planejada", () => {
    expect(naoPlanejada(meta({ id: "nova", dia: QUINTA }), p, QUINTA, [])).toBe(true);
    expect(naoPlanejada(meta({ id: "planejada", dia: QUINTA }), p, QUINTA, [])).toBe(false);
  });

  it("a cópia reprogramada não é imprevisto", () => {
    expect(naoPlanejada(meta({ id: "copia", dia: QUINTA, origemId: "x" }), p, QUINTA, [])).toBe(false);
  });

  it("a meta vinda de outra semana com registro no plano não é imprevisto", () => {
    const veio = meta({ id: "veio", dia: QUINTA });
    expect(naoPlanejada(veio, p, QUINTA, [registro({ metaId: "veio", noPlano: true })])).toBe(false);
    expect(naoPlanejada(veio, p, QUINTA, [registro({ metaId: "veio", noPlano: false })])).toBe(true);
  });

  it("semana sem referência, em montagem ou dia anterior ao envio não tem imprevisto", () => {
    const nova = meta({ id: "nova", dia: QUINTA });
    expect(naoPlanejada(nova, plano([], { referenciaEm: "" }), QUINTA, [])).toBe(false);
    expect(naoPlanejada(nova, null, QUINTA, [])).toBe(false);
    expect(naoPlanejada(meta({ id: "nova", dia: "2026-10-19" }), p, "2026-10-19", [])).toBe(false);
    // Enviado na quarta: segunda e terça não foram planejadas — nem imprevistas.
    const naQuarta = plano([], { referenciaEm: "2026-10-21T13:00:00.000Z" });
    expect(naoPlanejada(meta({ id: "terca", dia: "2026-10-20" }), naQuarta, QUINTA, [])).toBe(false);
    expect(naoPlanejada(nova, naQuarta, QUINTA, [])).toBe(true);
  });

  it("protege a meta do planejamento fixo e a que tem horas", () => {
    expect(metaProtegida(meta({ id: "planejada" }), p, QUINTA, [], false)).toBe("planejamento");
    expect(metaProtegida(meta({ id: "planejada" }), p, "2026-10-19", [], false)).toBeNull(); // em montagem
    expect(metaProtegida(meta({ id: "planejada" }), p, "2026-10-19", [], true)).toBe("horas");
    expect(metaProtegida(meta({ id: "veio" }), p, QUINTA, [registro({ metaId: "veio" })], false)).toBe("planejamento");
    expect(metaProtegida(meta({ id: "nova" }), p, QUINTA, [], false)).toBeNull();
  });

  it("a cópia reprogramada de uma meta do plano também só sai pelo cancelamento", () => {
    // A origem está na referência fixa, ou teve um registro feito no plano.
    expect(metaProtegida(meta({ id: "copia", origemId: "planejada" }), p, QUINTA, [], false, ["planejada"])).toBe("planejamento");
    expect(metaProtegida(meta({ id: "copia", origemId: "veio" }), p, QUINTA, [registro({ metaId: "veio" })], false, ["veio"])).toBe("planejamento");
    // A cópia de um imprevisto, e qualquer cópia na montagem, continuam livres.
    expect(metaProtegida(meta({ id: "copia", origemId: "nova" }), p, QUINTA, [], false, ["nova"])).toBeNull();
    expect(metaProtegida(meta({ id: "copia", origemId: "planejada" }), p, "2026-10-19", [], false, ["planejada"])).toBeNull();
    // Nas telas, a cadeia vem das metas da semana.
    const semana = [meta({ id: "planejada", dia: "2026-10-21", status: "parcial" }), meta({ id: "copia", dia: QUINTA, origemId: "planejada" })];
    expect(situacaoNoPlano(semana[1], p, QUINTA, [], semana)).toMatchObject({ noPlano: true, naoPlanejada: false, diaPlanejado: "" });
    expect(situacaoNoPlano(semana[1], p, QUINTA, [])).toMatchObject({ noPlano: false });
  });

  it("o dia planejado vem da referência ou, fora dela, do primeiro registro no plano", () => {
    expect(diaPlanejado(meta({ id: "planejada" }), p, QUINTA, [])).toBe(QUINTA);
    const registros = [
      registro({ metaId: "veio", diaDe: "2026-10-16", criadoEm: "2026-10-16T10:00:00.000Z" }),
      registro({ metaId: "veio", diaDe: "2026-10-15", criadoEm: "2026-10-15T10:00:00.000Z" }),
      registro({ metaId: "veio", diaDe: "2026-10-14", noPlano: false, criadoEm: "2026-10-14T10:00:00.000Z" }),
    ];
    expect(diaPlanejado(meta({ id: "veio" }), p, QUINTA, registros)).toBe("2026-10-15");
    expect(diaPlanejado(meta({ id: "nova" }), p, QUINTA, [])).toBe("");
  });
});

describe("compararComReferencia", () => {
  const p = plano([
    item("cancelada", "2026-10-20"),
    item("remanejada", "2026-10-22"),
    item("levada", "2026-10-23"),
    item("retirada", "2026-10-21"),
    item("intacta", "2026-10-21"),
    item("engano", "2026-10-20"),
    item("voltou", "2026-10-22"),
  ]);
  const metas = [
    meta({ id: "cancelada", dia: "2026-10-20", status: "cancelada", motivo: "cliente", observacao: "Pedido do gestor do contrato." }),
    meta({ id: "remanejada", dia: "2026-10-23" }),
    meta({ id: "intacta", dia: "2026-10-21", status: "completo" }),
    meta({ id: "engano", dia: "2026-10-20", status: "cancelada", motivo: "engano" }),
    meta({ id: "voltou", dia: "2026-10-22" }),
    meta({ id: "nova", dia: "2026-10-22" }),
    meta({ id: "nova-cancelada", dia: "2026-10-22", status: "cancelada", motivo: "prioridade" }),
    meta({ id: "copia", dia: "2026-10-22", origemId: "intacta" }),
  ];
  const alteracoes = [
    registro({ metaId: "cancelada", tipo: "cancelamento", diaDe: "2026-10-20", diaPara: "", motivo: "cliente" }),
    registro({ metaId: "remanejada", diaDe: "2026-10-22", diaPara: "2026-10-23", motivo: "clima" }),
    registro({ metaId: "levada", diaDe: "2026-10-23", diaPara: "2026-10-27", motivo: "terceiros", detalhe: "Aguardando a planta." }),
    registro({ metaId: "voltou", diaDe: "2026-10-22", diaPara: "2026-10-23", criadoEm: "2026-10-21T10:00:00.000Z" }),
    registro({ metaId: "voltou", diaDe: "2026-10-23", diaPara: "2026-10-22", motivo: "", criadoEm: "2026-10-21T11:00:00.000Z" }),
  ];

  it("classifica a cancelada, a remanejada, a levada para outra semana, a não planejada e a retirada", () => {
    const c = compararComReferencia(p, metas, alteracoes);
    expect(c.canceladas.map((x) => [x.item.metaId, x.motivo, x.detalhe])).toEqual([["cancelada", "cliente", "Pedido do gestor do contrato."]]);
    expect(c.canceladas[0].alteracao?.tipo).toBe("cancelamento");
    expect(c.remanejadas.map((x) => [x.item.metaId, x.de, x.para, x.motivo])).toEqual([["remanejada", "2026-10-22", "2026-10-23", "clima"]]);
    expect(c.levadasParaForaDaSemana.map((x) => [x.item.metaId, x.para, x.motivo, x.detalhe])).toEqual([
      ["levada", "2026-10-27", "terceiros", "Aguardando a planta."],
    ]);
    // Sem a cancelada (já é cancelada) e sem a cópia (é pendência herdada).
    expect(c.naoPlanejadas.map((m) => m.id)).toEqual(["nova"]);
    expect(c.retiradas.map((i) => i.metaId)).toEqual(["retirada"]);
  });

  it("a volta ao dia planejado não conta, e a “Lançada por engano” fica de fora", () => {
    const c = compararComReferencia(p, metas, alteracoes);
    const ids = [...c.canceladas, ...c.remanejadas, ...c.levadasParaForaDaSemana].map((x) => x.item.metaId);
    expect(ids).not.toContain("voltou");
    expect(ids).not.toContain("engano");
  });

  it("a continuação do item também conta: a cópia cancelada ou levada a outro dia", () => {
    const pc = plano([item("memorial", "2026-10-19"), item("laudo", "2026-10-20"), item("spda", "2026-10-20")]);
    const continuacao = [
      meta({ id: "memorial", dia: "2026-10-19", status: "parcial" }),
      meta({ id: "c-memorial", dia: "2026-10-22", origemId: "memorial", descricao: "Memorial" }),
      meta({ id: "laudo", dia: "2026-10-20", status: "nao_realizado" }),
      meta({ id: "c-laudo", dia: "2026-10-21", origemId: "laudo", status: "cancelada", motivo: "cliente", observacao: "Pedido do gestor do contrato." }),
      // Movida pelo reencerramento do dia de origem, sem registro: ninguém a alterou.
      meta({ id: "spda", dia: "2026-10-20", status: "parcial" }),
      meta({ id: "c-spda", dia: "2026-10-23", origemId: "spda" }),
    ];
    const registros = [registro({ metaId: "c-memorial", diaDe: "2026-10-20", diaPara: "2026-10-22", motivo: "terceiros" })];
    const c = compararComReferencia(pc, continuacao, registros);
    expect(c.remanejadas.map((x) => [x.item.metaId, x.item.descricao, x.de, x.para, x.motivo])).toEqual([
      ["c-memorial", "Memorial", "2026-10-20", "2026-10-22", "terceiros"],
    ]);
    expect(c.canceladas.map((x) => [x.item.metaId, x.item.dia, x.motivo, x.detalhe])).toEqual([["c-laudo", "2026-10-21", "cliente", "Pedido do gestor do contrato."]]);
    expect(c.naoPlanejadas).toEqual([]);
  });

  it("semana sem referência não tem comparação", () => {
    const c = compararComReferencia(plano([], { referenciaEm: "" }), metas, alteracoes);
    expect(c).toEqual({ canceladas: [], remanejadas: [], levadasParaForaDaSemana: [], naoPlanejadas: [], retiradas: [] });
  });
});

describe("cumprimentoDoPlanejado", () => {
  it("nunca passa de 100%: 10 planejadas, todas concluídas, 1 remanejada por motivo externo dá 10 de 10", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `m${i}`);
    const p = plano(ids.map((id) => item(id, "2026-10-22")));
    const metas = ids.map((id, i) => meta({ id, dia: i === 0 ? "2026-10-23" : "2026-10-22", status: "completo" }));
    const r = cumprimentoDoPlanejado(p, metas, [registro({ metaId: "m0", motivo: "clima" })]);
    expect(r).toEqual({ planejadas: 10, concluidas: 10, desconsideradas: 0, base: 10, porMotivo: {} });
  });

  it("a cópia reprogramada concluída na semana conta como entregue", () => {
    const p = plano([item("orig", "2026-10-20")]);
    const metas = [
      meta({ id: "orig", dia: "2026-10-20", status: "parcial", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-21" }),
      meta({ id: "c1", dia: "2026-10-21", status: "nao_realizado", origemId: "orig", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-22" }),
      meta({ id: "c2", dia: "2026-10-22", status: "completo", origemId: "c1" }),
    ];
    expect(cumprimentoDoPlanejado(p, metas, [])).toMatchObject({ planejadas: 1, concluidas: 1, base: 1 });
    // Sem a última cópia (ela foi para a semana seguinte), não foi entregue.
    expect(cumprimentoDoPlanejado(p, metas.slice(0, 2), [])).toMatchObject({ planejadas: 1, concluidas: 0, base: 1 });
  });

  it("a não concluída por motivo externo sai do denominador; tempo insuficiente e outro motivo continuam contando", () => {
    const p = plano([
      item("feita", "2026-10-20"),
      item("cancelada", "2026-10-21"),
      item("chuva", "2026-10-22"),
      item("tempo", "2026-10-22"),
      item("outro", "2026-10-23"),
      item("levada", "2026-10-23"),
      item("engano", "2026-10-23"),
      item("retirada", "2026-10-23"),
    ]);
    const metas = [
      meta({ id: "feita", dia: "2026-10-20", status: "completo", motivo: "clima" }),
      meta({ id: "cancelada", dia: "2026-10-21", status: "cancelada", motivo: "cliente" }),
      meta({ id: "chuva", dia: "2026-10-22", status: "nao_realizado", motivo: "clima" }),
      meta({ id: "tempo", dia: "2026-10-22", status: "parcial", motivo: "tempo" }),
      meta({ id: "outro", dia: "2026-10-23", status: "nao_realizado", motivo: "outro" }),
      meta({ id: "engano", dia: "2026-10-23", status: "cancelada", motivo: "engano" }),
    ];
    const alteracoes = [registro({ metaId: "levada", diaDe: "2026-10-23", diaPara: "2026-10-28", motivo: "terceiros" })];
    expect(cumprimentoDoPlanejado(p, metas, alteracoes)).toEqual({
      planejadas: 6,
      concluidas: 1,
      desconsideradas: 3,
      base: 3,
      porMotivo: { cliente: 1, clima: 1, terceiros: 1 },
    });
  });

  it("com a origem e a cópia nos itens, a demanda conta uma vez", () => {
    // A referência gravada antes de `fotografarSemana` deixar a cópia de fora.
    const p = plano([item("memorial", "2026-10-19"), item("copia", "2026-10-20"), item("laudo", "2026-10-21")]);
    const metas = [
      meta({ id: "memorial", dia: "2026-10-19", status: "parcial", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-20" }),
      meta({ id: "copia", dia: "2026-10-20", origemId: "memorial", status: "completo" }),
      meta({ id: "laudo", dia: "2026-10-21", status: "nao_realizado", motivo: "tempo" }),
    ];
    expect(cumprimentoDoPlanejado(p, metas, [])).toMatchObject({ planejadas: 2, concluidas: 1, base: 2 });
    const pendente = metas.map((m) => (m.id === "copia" ? { ...m, status: "pendente" as const } : m));
    expect(cumprimentoDoPlanejado(p, pendente, [])).toMatchObject({ planejadas: 2, concluidas: 0, base: 2 });
  });

  it("semana sem referência devolve null", () => {
    expect(cumprimentoDoPlanejado(plano([], { referenciaEm: "" }), [], [])).toBeNull();
    expect(cumprimentoDoPlanejado(null, [], [])).toBeNull();
  });
});

describe("antecedencia", () => {
  it("compara o dia do registro em São Paulo com o dia planejado", () => {
    const QUINTA = "2026-10-22";
    expect(antecedencia({ criadoEm: "2026-10-21T15:00:00.000Z" }, QUINTA)).toBe("antes");
    expect(antecedencia({ criadoEm: "2026-10-22T02:30:00.000Z" }, QUINTA)).toBe("antes"); // 23h30 de quarta
    expect(antecedencia({ criadoEm: "2026-10-22T10:00:00.000Z" }, QUINTA)).toBe("no_dia"); // 7h, a chuva
    expect(antecedencia({ criadoEm: "2026-10-23T02:00:00.000Z" }, QUINTA)).toBe("no_dia"); // 23h de quinta
    expect(antecedencia({ criadoEm: "2026-10-23T12:00:00.000Z" }, QUINTA)).toBe("depois");
  });
});

describe("motivos", () => {
  it("cada situação oferece só os seus", () => {
    expect(motivosPara("cancelar").map((m) => m.value)).toEqual(["cliente", "terceiros", "prioridade", "engano", "outro"]);
    expect(motivosPara("mudar_dia").map((m) => m.value)).not.toContain("engano");
    expect(aceitaMotivo("clima", "cancelar")).toBe(false);
    expect(aceitaMotivo("clima", "nao_concluida")).toBe(true);
  });

  it("a edição da meta aceita só o motivo da não conclusão", () => {
    expect(updateMetaSchema.safeParse({ motivo: "clima" }).success).toBe(true);
    expect(updateMetaSchema.safeParse({ motivo: "" }).success).toBe(true);
    expect(updateMetaSchema.safeParse({ motivo: "engano" }).success).toBe(false);
    expect(updateMetaSchema.safeParse({ status: "cancelada" }).success).toBe(false);
  });

  it("a alteração separa mudar de dia, cancelar e reativar", () => {
    expect(alteracaoMetaSchema.parse({ acao: "mudar_dia", dia: "2026-10-23" })).toEqual({
      acao: "mudar_dia", dia: "2026-10-23", motivo: "", detalhe: "",
    });
    expect(alteracaoMetaSchema.safeParse({ acao: "mudar_dia", dia: "2026-10-23", motivo: "engano" }).success).toBe(false);
    expect(alteracaoMetaSchema.safeParse({ acao: "cancelar", motivo: "clima" }).success).toBe(false);
    expect(alteracaoMetaSchema.safeParse({ acao: "reativar" }).success).toBe(true);
    expect(alteracaoMetaSchema.safeParse({ acao: "excluir" }).success).toBe(false);
  });
});

describe("cancelada nos números do dia", () => {
  it("resumirMetas tira a cancelada do total e a conta à parte; a “Lançada por engano” não conta em nada", () => {
    const r = resumirMetas([
      meta({ id: "a", status: "completo" }),
      meta({ id: "b", status: "cancelada", motivo: "cliente" }),
      meta({ id: "c", status: "cancelada", motivo: "engano" }),
      meta({ id: "d", status: "pendente" }),
    ]);
    expect(r).toMatchObject({ total: 2, completas: 1, pendentes: 1, canceladas: 1 });
  });

  it("um status desconhecido não cai em pendentes por omissão", () => {
    expect(resumirMetas([meta({ status: "adiada" as StatusMeta })])).toMatchObject({ total: 0, pendentes: 0 });
  });

  it("encerra um dia só com metas canceladas, exigindo a justificativa de horário se faltar jornada", () => {
    const base = { dia: "2026-10-22", metas: [meta({ status: "cancelada", motivo: "clima" })], justificativaHorario: "", diasEncerrados: new Set<string>() };
    expect(validarEncerramento({ ...base, minutosApontados: 480, minutosJornada: 480 })).toEqual([]);
    expect(validarEncerramento({ ...base, minutosApontados: 0, minutosJornada: 480 })).toEqual([
      expect.objectContaining({ metaId: null, campo: "horario" }),
    ]);
  });

  it("parcial com motivo externo continua exigindo observação, plano de ação e encaminhamento", () => {
    const p = validarEncerramento({
      dia: "2026-10-22",
      metas: [meta({ status: "parcial", motivo: "clima" })],
      minutosApontados: 480,
      minutosJornada: 480,
      justificativaHorario: "",
      diasEncerrados: new Set(),
    });
    expect(p).toHaveLength(3);
  });

  it("a cancelada não é demanda da semana", () => {
    expect(
      demandasDaSemana(
        [meta({ id: "a", tarefaId: "t1", status: "cancelada", motivo: "cliente" }), meta({ id: "b", tarefaId: "t2" })],
        [{ id: "t1", titulo: "Solar" }, { id: "t2", titulo: "Escola Horizonte" }],
      ),
    ).toEqual(["Escola Horizonte"]);
  });
});

describe("reprogramação com alterações", () => {
  const origem = meta({
    id: "orig", dia: "2026-10-20", status: "parcial", observacao: "x", planoAcao: "y", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-23",
  });
  const copia = meta({ id: "c1", dia: "2026-10-21", origemId: "orig", reprogramadaDe: "2026-10-20", reprogramacoes: 1 });

  it("não move nem apaga a cópia pendente que tem registro de alteração", () => {
    // A rota junta as cópias com horas e as com registro no mesmo conjunto.
    const trabalhadas = new Set([registro({ metaId: "c1" }).metaId]);
    expect(planejarReprogramacoes([origem], [copia], trabalhadas)).toEqual({ criar: [], mover: [], remover: [] });
    expect(planejarReprogramacoes([{ ...origem, status: "completo" }], [copia], trabalhadas).remover).toEqual([]);
  });

  it("a cancelada não gera cópia e apaga a cópia intacta", () => {
    const cancelada = { ...origem, status: "cancelada" as const, motivo: "cliente" as const };
    expect(planejarReprogramacoes([cancelada], [])).toEqual({ criar: [], mover: [], remover: [] });
    expect(planejarReprogramacoes([cancelada], [copia]).remover).toEqual(["c1"]);
  });

  it("a cópia criada nasce sem motivo", () => {
    expect(planejarReprogramacoes([origem], []).criar[0]).toMatchObject({ motivo: "", status: "pendente" });
  });
});

describe("alterações nos avisos", () => {
  const metasDoDia = [
    meta({ id: "a", status: "completo" }),
    meta({ id: "b", status: "cancelada", motivo: "cliente" }),
    meta({ id: "c", status: "cancelada", motivo: "engano" }),
  ];

  it("o aviso de encerramento traz as partes novas só quando há o que contar", () => {
    expect(textoNotificacao("Paulo Souza", "2026-10-22", metasDoDia, 480, 480, false, { alteracoes: 2, naoPlanejadas: 1 }).mensagem).toBe(
      "22/10 · 1 de 1 meta concluída · 1 cancelada · 2 alterações no planejamento · 1 não planejada · 8h apontadas de 8h de jornada.",
    );
    expect(textoNotificacao("G", "2026-10-22", metasDoDia.slice(0, 1), 480, 480, false, { alteracoes: 1, naoPlanejadas: 2 }).mensagem).toBe(
      "22/10 · 1 de 1 meta concluída · 1 alteração no planejamento · 2 não planejadas · 8h apontadas de 8h de jornada.",
    );
    // Sem nada novo, o texto é exatamente o de antes.
    const antes = textoNotificacao("G", "2026-10-22", metasDoDia.slice(0, 1), 480, 480, false);
    expect(textoNotificacao("G", "2026-10-22", metasDoDia.slice(0, 1), 480, 480, false, { alteracoes: 0, naoPlanejadas: 0 })).toEqual(antes);
    expect(antes.mensagem).toBe("22/10 · 1 de 1 meta concluída · 8h apontadas de 8h de jornada.");
  });

  it("conta as metas de outros dias alteradas no dia, pelo último registro de cada uma", () => {
    const registros = [
      registro({ metaId: "b", tipo: "cancelamento", diaDe: "2026-10-22", diaPara: "", motivo: "cliente" }), // do próprio dia
      registro({ metaId: "quinta", diaDe: "2026-10-23", diaPara: "2026-10-26" }),
      registro({ metaId: "mudou-duas", diaDe: "2026-10-23", diaPara: "2026-10-24", criadoEm: "2026-10-22T10:00:00.000Z" }),
      registro({ metaId: "mudou-duas", diaDe: "2026-10-24", diaPara: "2026-10-26", criadoEm: "2026-10-22T11:00:00.000Z" }),
      registro({ metaId: "desfeita", tipo: "cancelamento", diaPara: "", motivo: "cliente", criadoEm: "2026-10-22T10:00:00.000Z" }),
      registro({ metaId: "desfeita", tipo: "reativacao", diaPara: "", motivo: "", criadoEm: "2026-10-22T10:05:00.000Z" }),
      registro({ metaId: "duplicada", tipo: "cancelamento", diaPara: "", motivo: "engano" }),
    ];
    expect(alteracoesEmOutrosDias(registros, new Set(metasDoDia.map((m) => m.id)))).toBe(2);
  });

  it("não conta o ajuste fora do planejamento fixo nem a meta que voltou ao dia planejado", () => {
    const registros = [
      // Na montagem, em semana nunca enviada ou em meta não planejada: livre, como no painel.
      registro({ metaId: "montagem", diaDe: "2026-10-23", diaPara: "2026-10-26", noPlano: false }),
      registro({ metaId: "voltou", diaDe: "2026-10-23", diaPara: "2026-10-26", criadoEm: "2026-10-22T10:00:00.000Z" }),
      registro({ metaId: "voltou", diaDe: "2026-10-26", diaPara: "2026-10-23", motivo: "", criadoEm: "2026-10-22T11:00:00.000Z" }),
      registro({ metaId: "foi", diaDe: "2026-10-23", diaPara: "2026-10-26" }),
    ];
    const planejado = (id: string) => (id === "voltou" || id === "foi" ? "2026-10-23" : "");
    expect(alteracoesEmOutrosDias(registros, new Set(), planejado)).toBe(1);
    // Sem o dia planejado, a volta conta como alteração.
    expect(alteracoesEmOutrosDias(registros, new Set())).toBe(2);
  });

  it("o reenvio com a referência fixa diz o que mudou desde o envio", () => {
    const p = plano([item("cancelada", "2026-10-20"), item("remanejada", "2026-10-22")], { referenciaEm: "2026-10-19T11:00:00.000Z" });
    const metas = [
      meta({ id: "cancelada", dia: "2026-10-20", status: "cancelada", motivo: "cliente" }),
      meta({ id: "remanejada", dia: "2026-10-23" }),
      meta({ id: "nova", dia: "2026-10-23" }),
    ];
    const diferencas = compararComReferencia(p, metas, [registro({ metaId: "remanejada", diaPara: "2026-10-23" })]);
    expect(textoPlanejamento("Paulo Souza", "2026-10-19", metas, [], true, diferencas)).toEqual({
      titulo: "Planejamento atualizado: Paulo Souza",
      mensagem: "19/10 a 25/10 · 2 metas em 1 dia · Desde o envio: 1 cancelada, 1 remanejada e 1 não planejada.",
    });
    // Sem diferenças, nem a parte aparece.
    const vazia = compararComReferencia(p, [meta({ id: "cancelada", dia: "2026-10-20" }), meta({ id: "remanejada", dia: "2026-10-22" })], []);
    expect(textoPlanejamento("G", "2026-10-19", [meta()], [], true, vazia)).toEqual(textoPlanejamento("G", "2026-10-19", [meta()], [], true));
  });
});

describe("o planejado nas telas", () => {
  const QUINTA = "2026-10-22";
  const SEXTA = "2026-10-23";
  const p = plano([item("vistoria", QUINTA, { descricao: "Vistoria na Escola Horizonte" }), item("laudo", QUINTA)]);

  it("a meta no dia planejado não leva marca nenhuma", () => {
    expect(situacaoNoPlano(meta({ id: "vistoria", dia: QUINTA }), p, QUINTA, [])).toEqual({
      noPlano: true,
      diaPlanejado: QUINTA,
      naoPlanejada: false,
      planejadoComo: "",
      remanejada: null,
      cancelamento: null,
    });
  });

  it("a remanejada diz de onde veio e o motivo; a descrição trocada mostra o planejado", () => {
    const registros = [
      registro({ metaId: "vistoria", diaDe: QUINTA, diaPara: SEXTA, motivo: "clima" }),
      registro({ metaId: "outra", diaDe: QUINTA, diaPara: SEXTA, motivo: "cliente" }),
    ];
    const s = situacaoNoPlano(meta({ id: "vistoria", dia: SEXTA, descricao: "Vistoria na Escola Horizonte (bloco B)" }), p, QUINTA, registros);
    expect(s.remanejada).toEqual({ de: QUINTA, motivo: "clima" });
    expect(s.planejadoComo).toBe("Vistoria na Escola Horizonte");
    // De volta ao dia planejado, não é mais remanejada.
    expect(situacaoNoPlano(meta({ id: "vistoria", dia: QUINTA }), p, QUINTA, registros).remanejada).toBeNull();
  });

  it("a meta incluída depois é não planejada; em montagem, nada é marcado", () => {
    expect(situacaoNoPlano(meta({ id: "nova", dia: QUINTA }), p, QUINTA, [])).toMatchObject({ noPlano: false, naoPlanejada: true, diaPlanejado: "" });
    const segunda = situacaoNoPlano(meta({ id: "vistoria", dia: SEXTA, descricao: "Outra" }), p, "2026-10-19", []);
    expect(segunda).toMatchObject({ noPlano: false, naoPlanejada: false, planejadoComo: "", remanejada: null });
  });

  it("a cancelada traz o registro do cancelamento em vigor", () => {
    const registros = [
      registro({ id: "c1", metaId: "laudo", tipo: "cancelamento", diaDe: QUINTA, diaPara: "", motivo: "cliente", criadoEm: "2026-10-22T11:00:00.000Z" }),
      registro({ id: "r1", metaId: "laudo", tipo: "reativacao", diaDe: QUINTA, diaPara: "", motivo: "", criadoEm: "2026-10-22T12:00:00.000Z" }),
      registro({ id: "c2", metaId: "laudo", tipo: "cancelamento", diaDe: QUINTA, diaPara: "", motivo: "terceiros", criadoEm: "2026-10-22T13:00:00.000Z" }),
    ];
    const cancelada = meta({ id: "laudo", dia: QUINTA, status: "cancelada", motivo: "terceiros" });
    expect(situacaoNoPlano(cancelada, p, QUINTA, registros).cancelamento?.id).toBe("c2");
    expect(situacaoNoPlano(meta({ id: "laudo", dia: QUINTA }), p, QUINTA, registros).cancelamento).toBeNull();
  });

  it("as levadas do dia valem pela última saída de cada meta e somem quando ela volta", () => {
    const registros = [
      registro({ metaId: "vistoria", diaDe: QUINTA, diaPara: SEXTA, motivo: "clima", criadoEm: "2026-10-22T10:00:00.000Z" }),
      registro({ metaId: "vistoria", diaDe: SEXTA, diaPara: "2026-10-26", motivo: "cliente", criadoEm: "2026-10-22T11:00:00.000Z" }),
      registro({ metaId: "voltou", diaDe: QUINTA, diaPara: SEXTA, criadoEm: "2026-10-22T10:00:00.000Z" }),
      registro({ metaId: "voltou", diaDe: SEXTA, diaPara: QUINTA, motivo: "", criadoEm: "2026-10-22T10:30:00.000Z" }),
      registro({ metaId: "laudo", tipo: "cancelamento", diaDe: QUINTA, diaPara: "", motivo: "cliente" }),
    ];
    expect(levadasDoDia(QUINTA, registros, new Set(["voltou", "laudo"]))).toEqual([
      { metaId: "vistoria", descricao: "Vistoria na Escola Horizonte", para: SEXTA, motivo: "clima", detalhe: "" },
    ]);
    expect(levadasDoDia(SEXTA, registros, new Set()).map((l) => [l.metaId, l.para])).toEqual([
      ["voltou", QUINTA],
      ["vistoria", "2026-10-26"],
    ]);
  });

  it("a linha do planejado só traz força maior e imprevistos quando há", () => {
    expect(textoPlanejado({ planejadas: 9, concluidas: 7, desconsideradas: 2 }, 3, 260)).toBe(
      "Planejado: 9 metas · 7 concluídas · 2 alteradas por força maior · 3 não planejadas (4h 20min)",
    );
    expect(textoPlanejado({ planejadas: 1, concluidas: 1, desconsideradas: 1 }, 1, 0)).toBe(
      "Planejado: 1 meta · 1 concluída · 1 alterada por força maior · 1 não planejada",
    );
    expect(textoPlanejado({ planejadas: 4, concluidas: 0, desconsideradas: 0 }, 0, 0)).toBe("Planejado: 4 metas · 0 concluídas");
  });

  it("o resumo do dia traz a cancelada com o motivo, a não planejada e as metas levadas", () => {
    const base = {
      nome: "Paulo Souza",
      dia: QUINTA,
      diaSemana: "quinta-feira",
      metas: [
        meta({ id: "a", dia: QUINTA, descricao: "Laudo do SPDA", status: "cancelada", motivo: "cliente", observacao: "Pedido do gestor do contrato." }),
        meta({ id: "b", dia: QUINTA, descricao: "Orçamento das luminárias", status: "completo" }),
      ],
      horario: "08:00 – 12:00",
      minutosApontadosDia: 240,
      justificativaHorario: "",
    };
    const texto = textoResumo({
      ...base,
      minutosPorMeta: new Map([["b", 130]]),
      naoPlanejadas: new Set(["a", "b"]),
      levadas: [{ metaId: "v", descricao: "Vistoria na Escola Horizonte", para: SEXTA, motivo: "clima", detalhe: "Chuva forte." }],
    });
    expect(texto).toContain("• Laudo do SPDA — Cancelada · Solicitação do cliente\n  Observação: Pedido do gestor do contrato.");
    // A cancelada não leva "Não planejada": já aparece como cancelada.
    expect(texto).toContain("• Orçamento das luminárias — Completo (2h 10min) · Não planejada");
    expect(texto).toContain("• Vistoria na Escola Horizonte — Levada para 23/10 · Condição climática\n  Detalhe: Chuva forte.");
    // Sem nada disso, o texto é o de antes (a cancelada só mostra o status e o motivo dela).
    const semExtras = textoResumo({ ...base, metas: [base.metas[1]] });
    expect(textoResumo({ ...base, metas: [base.metas[1]], naoPlanejadas: new Set(), levadas: [] })).toBe(semExtras);
    expect(semExtras).not.toContain("Levada");
    expect(semExtras).not.toContain("Não planejada");
  });
});

describe("botões da meta na tela", () => {
  const HOJE = "2026-10-22";

  it("mudar de dia só na pendente de hoje em diante sem horas; a protegida se cancela", () => {
    const pendente = meta({ dia: HOJE });
    expect(acoesDaMeta(pendente, false, 0, false, HOJE)).toEqual({ podeMudarDia: true, semMudarDia: "", remover: "excluir", semCancelar: "" });
    expect(acoesDaMeta(pendente, true, 0, false, HOJE)).toMatchObject({ podeMudarDia: true, remover: "cancelar" });
    // Com horas (ou o cronômetro correndo), não muda de dia e não se exclui.
    expect(acoesDaMeta(pendente, false, 30, false, HOJE)).toMatchObject({ podeMudarDia: false, remover: "cancelar" });
    expect(acoesDaMeta(pendente, false, 0, true, HOJE).semMudarDia).toContain("horas apontadas");
    // Com o cronômetro correndo nela, o cancelamento espera a parada.
    expect(acoesDaMeta(pendente, true, 0, true, HOJE)).toMatchObject({
      remover: "cancelar", semCancelar: "Pare o cronômetro desta meta antes de cancelá-la.",
    });
    expect(acoesDaMeta(pendente, true, 30, false, HOJE).semCancelar).toBe("");
    expect(acoesDaMeta(meta({ dia: "2026-10-21" }), false, 0, false, HOJE).semMudarDia).toContain("dias que já passaram");
  });

  it("a protegida já classificada não oferece remover: o caminho é o encerramento", () => {
    expect(acoesDaMeta(meta({ dia: HOJE, status: "completo" }), true, 0, false, HOJE)).toEqual({
      podeMudarDia: false, semMudarDia: "", remover: null, semCancelar: "",
    });
    expect(acoesDaMeta(meta({ dia: HOJE, status: "completo" }), false, 0, false, HOJE).remover).toBe("excluir");
  });

  it("a nova data sugerida é o próximo dia com jornada e aberto", () => {
    const jornadas = { "2026-10-23": 480, "2026-10-24": 0, "2026-10-25": 0 };
    expect(proximoDiaComJornada(HOJE, jornadas, new Set())).toBe("2026-10-23");
    // Sexta encerrada; sábado e domingo sem jornada; segunda fora da semana carregada vale como dia útil.
    expect(proximoDiaComJornada(HOJE, jornadas, new Set(["2026-10-23"]))).toBe("2026-10-26");
  });
});
