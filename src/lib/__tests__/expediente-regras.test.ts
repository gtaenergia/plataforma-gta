import { describe, expect, it } from "vitest";
import { CONFIG_CAPACIDADE_PADRAO, type ConfigCapacidade } from "../capacidade/types";
import {
  TOLERANCIA_HORARIO_MIN,
  conferirVinculoMeta,
  copiaTrabalhada,
  demandasDaSemana,
  diaEmSaoPaulo,
  exigeJustificativaHorario,
  foraDasMetasDoDia,
  intervalosDoDia,
  jornadaDoDia,
  limitesDoDia,
  metaParaRetomar,
  minutosApontados,
  minutosForaDasMetas,
  minutosPorMeta,
  ordenarMetas,
  planejarReprogramacoes,
  resumirMetas,
  segundaDe,
  textoCumprimento,
  textoNotificacao,
  textoPlanejamento,
  textoResumo,
  validarEncerramento,
  type EntradaValidacao,
} from "../expediente/regras";
import type { Meta } from "../expediente/types";

/**
 * As regras que substituem a planilha "Controle de demanda". Os exemplos saem
 * dela: o orçamento do Residencial Ipê feito com o consumo de um mês só e
 * pendente da resposta do cliente, o turno partido em dois blocos.
 */

const meta = (over: Partial<Meta> = {}): Meta => ({
  id: "m1",
  usuarioEmail: "paulo@gta.com",
  dia: "2026-10-16",
  ordem: 1,
  descricao: "Fazer orçamento solar do Residencial Ipê",
  tarefaId: "",
  status: "completo",
  observacao: "",
  motivo: "",
  planoAcao: "",
  encaminhamento: "",
  reprogramadaPara: "",
  origemId: "",
  reprogramadaDe: "",
  reprogramacoes: 0,
  criadoEm: "2026-10-16T10:00:00.000Z",
  atualizadoEm: "2026-10-16T10:00:00.000Z",
  ...over,
});

const entrada = (over: Partial<EntradaValidacao> = {}): EntradaValidacao => ({
  dia: "2026-10-16",
  metas: [meta()],
  minutosApontados: 480,
  minutosJornada: 480,
  justificativaHorario: "",
  diasEncerrados: new Set(),
  ...over,
});

describe("jornadaDoDia", () => {
  const config: ConfigCapacidade = {
    ...CONFIG_CAPACIDADE_PADRAO,
    pessoas: { "paulo@gta.com": { minutosPorDia: 360, diasUteis: [1, 2, 3, 4, 5, 6] } },
    feriados: ["2026-10-12"],
  };

  it("usa a jornada própria da pessoa", () => {
    expect(jornadaDoDia(config, "paulo@gta.com", "2026-10-13")).toBe(360); // terça
    expect(jornadaDoDia(config, "paulo@gta.com", "2026-10-17")).toBe(360); // sábado está na jornada dele
  });

  it("cai no padrão da equipe para quem não tem ajuste", () => {
    expect(jornadaDoDia(config, "outro@gta.com", "2026-10-13")).toBe(480);
    expect(jornadaDoDia(config, "outro@gta.com", "2026-10-17")).toBe(0);
  });

  it("zera em domingo e feriado", () => {
    expect(jornadaDoDia(config, "paulo@gta.com", "2026-10-18")).toBe(0);
    expect(jornadaDoDia(config, "paulo@gta.com", "2026-10-12")).toBe(0);
  });
});

describe("exigeJustificativaHorario", () => {
  it("tolera a diferença pequena", () => {
    expect(exigeJustificativaHorario(480 - TOLERANCIA_HORARIO_MIN, 480)).toBe(false);
  });

  it("exige quando a falta passa da tolerância", () => {
    expect(exigeJustificativaHorario(480 - TOLERANCIA_HORARIO_MIN - 1, 480)).toBe(true);
  });

  it("dia sem jornada nunca exige", () => {
    expect(exigeJustificativaHorario(0, 0)).toBe(false);
  });
});

describe("limitesDoDia", () => {
  it("marca a meia-noite de São Paulo, e não a de UTC", () => {
    expect(limitesDoDia("2026-10-20")).toEqual({
      desde: "2026-10-20T03:00:00.000Z",
      ate: "2026-10-21T03:00:00.000Z",
    });
  });

  it("atravessa a virada do mês", () => {
    expect(limitesDoDia("2026-10-31").ate).toBe("2026-11-01T03:00:00.000Z");
  });

  it("aceita outro fuso", () => {
    expect(limitesDoDia("2026-10-20", "UTC").desde).toBe("2026-10-20T00:00:00.000Z");
  });

  it("o turno das 21h em São Paulo conta no próprio dia", () => {
    // 21:00–23:00 em São Paulo = 00:00–02:00 UTC do dia seguinte. Com a
    // meia-noite do servidor, estas duas horas sumiriam do dia trabalhado.
    const turno = { inicio: "2026-10-21T00:00:00.000Z", fim: "2026-10-21T02:00:00.000Z" };
    const { desde, ate } = limitesDoDia("2026-10-20");
    expect(minutosApontados([turno], desde, ate)).toBe(120);
  });
});

describe("intervalosDoDia", () => {
  const local = (s: string) => new Date(s).toISOString();

  it("reproduz o turno partido da planilha", () => {
    const { intervalos, minutos } = intervalosDoDia(
      [
        { inicio: local("2026-10-13T07:32"), fim: local("2026-10-13T11:50") },
        { inicio: local("2026-10-13T19:13"), fim: local("2026-10-13T20:55") },
      ],
      "2026-10-13",
    );
    expect(intervalos).toHaveLength(2);
    expect(minutos).toBe(258 + 102);
  });

  it("junta lançamentos encostados num intervalo só", () => {
    const { intervalos } = intervalosDoDia(
      [
        { inicio: local("2026-10-13T08:00"), fim: local("2026-10-13T10:00") },
        { inicio: local("2026-10-13T10:00"), fim: local("2026-10-13T11:00") },
      ],
      "2026-10-13",
    );
    expect(intervalos).toHaveLength(1);
    expect(intervalos[0].fim.getTime()).toBe(new Date("2026-10-13T11:00").getTime());
  });

  it("ignora o que pertence a outro dia", () => {
    const { minutos } = intervalosDoDia(
      [{ inicio: local("2026-10-13T23:00"), fim: local("2026-10-14T01:00") }],
      "2026-10-14",
    );
    expect(minutos).toBe(60);
  });
});

describe("validarEncerramento", () => {
  it("dia completo e dentro da jornada encerra sem pendências", () => {
    expect(validarEncerramento(entrada())).toEqual([]);
  });

  it("não encerra dia sem meta", () => {
    expect(validarEncerramento(entrada({ metas: [] }))).toHaveLength(1);
  });

  it("cobra a classificação da meta pendente", () => {
    const p = validarEncerramento(entrada({ metas: [meta({ status: "pendente" })] }));
    expect(p).toHaveLength(1);
    expect(p[0].metaId).toBe("m1");
  });

  it("meta parcial sem nada preenchido devolve as três pendências de uma vez", () => {
    const p = validarEncerramento(entrada({ metas: [meta({ status: "parcial" })] }));
    expect(p.map((x) => x.mensagem)).toEqual([
      expect.stringContaining("observação"),
      expect.stringContaining("plano de ação"),
      expect.stringContaining("reprogramada ou se aguarda terceiro"),
    ]);
  });

  it("aceita o caso da planilha: parcial, aguardando o cliente", () => {
    const m = meta({
      status: "parcial",
      observacao: "Feito considerando o consumo de setembro como a média de todos os meses.",
      planoAcao: "Aguardando o cliente informar o consumo dos outros meses para fazer novo orçamento.",
      encaminhamento: "aguardando",
    });
    expect(validarEncerramento(entrada({ metas: [m] }))).toEqual([]);
  });

  it("reprogramar exige data posterior ao dia", () => {
    const base = { status: "nao_realizado" as const, observacao: "x", planoAcao: "y", encaminhamento: "reprogramar" as const };
    expect(validarEncerramento(entrada({ metas: [meta({ ...base })] }))[0].mensagem).toContain("nova data");
    expect(validarEncerramento(entrada({ metas: [meta({ ...base, reprogramadaPara: "2026-10-16" })] }))[0].mensagem).toContain(
      "posterior a 16/10",
    );
    expect(validarEncerramento(entrada({ metas: [meta({ ...base, reprogramadaPara: "2026-10-19" })] }))).toEqual([]);
  });

  it("não reprograma para um dia já encerrado", () => {
    const m = meta({ status: "parcial", observacao: "x", planoAcao: "y", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-19" });
    const p = validarEncerramento(entrada({ metas: [m], diasEncerrados: new Set(["2026-10-19"]) }));
    expect(p[0].mensagem).toContain("19/10 já foi encerrado");
  });

  it("horário abaixo da jornada exige justificativa", () => {
    const p = validarEncerramento(entrada({ minutosApontados: 360 }));
    expect(p).toEqual([{ metaId: null, campo: "horario", mensagem: expect.stringContaining("6h") }]);
    expect(validarEncerramento(entrada({ minutosApontados: 360, justificativaHorario: "Consulta médica à tarde." }))).toEqual([]);
  });

  it("encurta descrição longa na mensagem", () => {
    const longa = "Atualizar orçamento solar do residencial Ipê, fazer orçamento para substituição das luminárias da Escola Horizonte";
    const p = validarEncerramento(entrada({ metas: [meta({ descricao: longa, status: "pendente" })] }));
    expect(p[0].mensagem).toContain("…”");
    expect(p[0].mensagem).not.toContain("Escola Horizonte");
  });

  // Encerrado com o cronômetro correndo, a meta continuava a somar horas
  // depois do relatório enviado.
  it("não encerra com o cronômetro correndo numa meta do dia", () => {
    expect(validarEncerramento(entrada({ metasEmAndamento: new Set(["m1"]) }))).toEqual([
      {
        metaId: "m1",
        campo: "cronometro",
        mensagem: "Pare o cronômetro da meta “Fazer orçamento solar do Residencial Ipê” antes de encerrar o expediente.",
      },
    ]);
    expect(validarEncerramento(entrada({ metasEmAndamento: new Set(["outra"]) }))).toEqual([]);
  });

  describe("com a cópia reprogramada já trabalhada", () => {
    const reprogramada = (reprogramadaPara: string) =>
      meta({ status: "parcial", observacao: "x", planoAcao: "y", encaminhamento: "reprogramar", reprogramadaPara });
    const copiasTrabalhadas = new Map([["m1", "2026-10-19"]]);

    it("recusa outra data: a cópia não sai do lugar", () => {
      const p = validarEncerramento(entrada({ metas: [reprogramada("2026-10-21")], copiasTrabalhadas }));
      expect(p.map((x) => x.mensagem)).toEqual([
        "A meta “Fazer orçamento solar do Residencial Ipê” já foi trabalhada em 19/10. Mantenha a reprogramação para essa data.",
      ]);
    });

    // O dia da cópia normalmente já foi encerrado — e, antes, isso impedia de
    // reencerrar o dia de origem sem trocar para uma data que nada aplicava.
    it("aceita a data da própria cópia, mesmo com aquele dia encerrado", () => {
      const p = validarEncerramento(
        entrada({ metas: [reprogramada("2026-10-19")], copiasTrabalhadas, diasEncerrados: new Set(["2026-10-19"]) }),
      );
      expect(p).toEqual([]);
    });
  });
});

describe("copiaTrabalhada", () => {
  const copia = meta({ id: "c1", status: "pendente" });

  it("é a classificada ou a que tem horas", () => {
    expect(copiaTrabalhada(copia, new Set())).toBe(false);
    expect(copiaTrabalhada(copia, new Set(["c1"]))).toBe(true);
    expect(copiaTrabalhada({ ...copia, status: "parcial" }, new Set())).toBe(true);
  });
});

describe("planejarReprogramacoes", () => {
  const reprogramada = meta({
    status: "parcial",
    observacao: "x",
    planoAcao: "y",
    encaminhamento: "reprogramar",
    reprogramadaPara: "2026-10-19",
  });
  const copia = (over: Partial<Meta> = {}) =>
    meta({ id: "c1", dia: "2026-10-19", status: "pendente", origemId: "m1", reprogramadaDe: "2026-10-16", reprogramacoes: 1, ...over });

  it("cria a cópia pendente no dia escolhido, no topo da lista", () => {
    const plano = planejarReprogramacoes([reprogramada], []);
    expect(plano.mover).toEqual([]);
    expect(plano.remover).toEqual([]);
    expect(plano.criar).toEqual([
      expect.objectContaining({
        dia: "2026-10-19",
        ordem: 0,
        status: "pendente",
        descricao: reprogramada.descricao,
        origemId: "m1",
        reprogramadaDe: "2026-10-16",
        reprogramacoes: 1,
        observacao: "",
        encaminhamento: "",
      }),
    ]);
  });

  it("conta a cadeia de adiamentos", () => {
    const plano = planejarReprogramacoes([{ ...reprogramada, reprogramacoes: 2 }], []);
    expect(plano.criar[0].reprogramacoes).toBe(3);
  });

  it("encerrar de novo não duplica a cópia", () => {
    expect(planejarReprogramacoes([reprogramada], [copia()])).toEqual({ criar: [], mover: [], remover: [] });
  });

  it("move a cópia quando a data muda", () => {
    const plano = planejarReprogramacoes([{ ...reprogramada, reprogramadaPara: "2026-10-21" }], [copia()]);
    expect(plano.mover).toEqual([{ id: "c1", dia: "2026-10-21" }]);
  });

  it("apaga a cópia quando a meta deixa de ser reprogramada", () => {
    const plano = planejarReprogramacoes([{ ...reprogramada, status: "completo" }], [copia()]);
    expect(plano.remover).toEqual(["c1"]);
  });

  it("nunca mexe numa cópia em que já se trabalhou", () => {
    const trabalhada = copia({ status: "completo" });
    expect(planejarReprogramacoes([{ ...reprogramada, reprogramadaPara: "2026-10-21" }], [trabalhada])).toEqual({
      criar: [],
      mover: [],
      remover: [],
    });
    expect(planejarReprogramacoes([{ ...reprogramada, status: "completo" }], [trabalhada]).remover).toEqual([]);
  });

  it("aguardando terceiro não gera cópia", () => {
    const plano = planejarReprogramacoes([{ ...reprogramada, encaminhamento: "aguardando" }], []);
    expect(plano.criar).toEqual([]);
  });

  // A cópia ainda pendente em que o cronômetro já correu: antes era movida
  // (ou apagada) no reencerramento, e as horas ficavam numa meta de outro dia.
  it("cópia pendente com horas apontadas conta como trabalhada", () => {
    const comHoras = new Set(["c1"]);
    expect(planejarReprogramacoes([{ ...reprogramada, reprogramadaPara: "2026-10-21" }], [copia()], comHoras)).toEqual({
      criar: [],
      mover: [],
      remover: [],
    });
    expect(planejarReprogramacoes([{ ...reprogramada, status: "completo" }], [copia()], comHoras).remover).toEqual([]);
  });

  it("horas em OUTRA cópia não protegem esta", () => {
    const plano = planejarReprogramacoes([{ ...reprogramada, reprogramadaPara: "2026-10-21" }], [copia()], new Set(["c9"]));
    expect(plano.mover).toEqual([{ id: "c1", dia: "2026-10-21" }]);
  });
});

describe("horas por meta", () => {
  const meta20 = { usuarioEmail: "paulo@gta.com", dia: "2026-10-20", status: "pendente" as const };
  const vinculo = (over: Partial<Parameters<typeof conferirVinculoMeta>[0]> = {}) =>
    conferirVinculoMeta({ meta: meta20, donoEmail: "paulo@gta.com", inicio: "2026-10-20T12:00:00.000Z", diaEncerrado: false, ...over });

  it("o dia do lançamento é o de São Paulo, e não o de UTC", () => {
    expect(diaEmSaoPaulo("2026-10-21T01:00:00.000Z")).toBe("2026-10-20"); // 22h em São Paulo
    expect(diaEmSaoPaulo("2026-10-20T03:00:00.000Z")).toBe("2026-10-20"); // a meia-noite
    expect(diaEmSaoPaulo("2026-10-20T02:59:00.000Z")).toBe("2026-10-19");
    expect(diaEmSaoPaulo("2026-10-20T12:00:00.000Z", "UTC")).toBe("2026-10-20");
    expect(diaEmSaoPaulo("ontem")).toBe("");
  });

  it("aceita meta do mesmo dono e do mesmo dia, sem diferenciar maiúsculas no e-mail", () => {
    expect(vinculo()).toBeNull();
    expect(vinculo({ donoEmail: " Paulo@GTA.com " })).toBeNull();
  });

  it("o lançamento das 22h de São Paulo (01h UTC do dia seguinte) entra na meta do próprio dia", () => {
    expect(vinculo({ inicio: "2026-10-21T01:00:00.000Z" })).toBeNull();
  });

  it("recusa meta de outra pessoa", () => {
    expect(vinculo({ donoEmail: "tiago@gta.com" })).toEqual({ status: 422, error: "A meta escolhida pertence a outra pessoa." });
  });

  it("recusa meta de outro dia, dizendo os dois dias", () => {
    expect(vinculo({ inicio: "2026-10-22T12:00:00.000Z" })).toEqual({
      status: 422,
      error: "A meta escolhida é de 20/10; o lançamento começa em 22/10. Escolha uma meta do dia ou deixe sem meta.",
    });
  });

  it("recusa meta cancelada", () => {
    expect(vinculo({ meta: { ...meta20, status: "cancelada" } })).toEqual({ status: 409, error: "Esta meta foi cancelada." });
    // O lançamento que já era da meta corrige o horário das horas de antes do
    // cancelamento — mas continua preso ao dia dela.
    expect(vinculo({ meta: { ...meta20, status: "cancelada" }, jaVinculada: true })).toBeNull();
    expect(vinculo({ meta: { ...meta20, status: "cancelada" }, jaVinculada: true, inicio: "2026-10-21T12:00:00.000Z" })?.status).toBe(422);
  });

  it("recusa dia encerrado", () => {
    expect(vinculo({ diaEncerrado: true })).toEqual({
      status: 409,
      error: "O expediente de 20/10 está encerrado. Reabra-o para vincular horas às metas dele.",
    });
  });

  it("recusa início inválido em vez de comparar com um dia vazio", () => {
    expect(vinculo({ inicio: "" })?.status).toBe(422);
  });

  it("a meta recebe a duração inteira do lançamento: turno das 22h às 2h = 4h", () => {
    const minutos = minutosPorMeta([
      { metaId: "a", inicio: "2026-10-21T01:00:00.000Z", fim: "2026-10-21T05:00:00.000Z" },
      { metaId: "a", inicio: "2026-10-20T12:00:00.000Z", fim: "2026-10-20T12:30:00.000Z" },
      { metaId: "b", inicio: "2026-10-20T13:00:00.000Z" }, // cronômetro em andamento
      { inicio: "2026-10-20T14:00:00.000Z", fim: "2026-10-20T15:00:00.000Z" }, // sem meta
    ], new Date("2026-10-20T13:20:00.000Z"));
    expect(Object.fromEntries(minutos)).toEqual({ a: 270, b: 20 });
  });

  it("fora das metas: pelas fatias do dia, sem os lançamentos ligados às metas do dia", () => {
    const local = (s: string) => new Date(s).toISOString();
    const fora = minutosForaDasMetas(
      [
        { metaId: "hoje", inicio: local("2026-10-20T08:00"), fim: local("2026-10-20T10:00") },
        { inicio: local("2026-10-20T10:00"), fim: local("2026-10-20T10:40") }, // avulso: conta
        { metaId: "ontem", inicio: local("2026-10-19T23:00"), fim: local("2026-10-20T01:00") }, // só a fatia de hoje
        { inicio: local("2026-10-20T23:30"), fim: local("2026-10-21T01:00") }, // só até a meia-noite
      ],
      "2026-10-20",
      new Set(["hoje"]),
    );
    expect(fora).toBe(40 + 60 + 30);
  });

  describe("o “Fora das metas” do cartão Horário", () => {
    const local = (s: string) => new Date(s).toISOString();
    const metasDoDia = [{ id: "hoje" }];
    const naMeta = { metaId: "hoje", inicio: local("2026-10-20T08:00"), fim: local("2026-10-20T10:00") };
    const avulso = { inicio: local("2026-10-20T10:00"), fim: local("2026-10-20T10:40") };

    it("não aparece enquanto nenhuma meta do dia tem horas — o histórico anterior ao vínculo seria todo “fora”", () => {
      expect(foraDasMetasDoDia([avulso], "2026-10-20", metasDoDia)).toBeNull();
      expect(foraDasMetasDoDia([avulso, { ...naMeta, metaId: "outra" }], "2026-10-20", metasDoDia)).toBeNull();
    });

    it("com horas na meta, mostra o avulso e oferece vinculá-lo", () => {
      expect(foraDasMetasDoDia([naMeta, avulso], "2026-10-20", metasDoDia)).toEqual({ minutos: 40, semMeta: true });
    });

    it("a madrugada ligada à meta da véspera conta como fora, mas não é oferecida para vincular", () => {
      const madrugada = { metaId: "ontem", inicio: local("2026-10-19T23:00"), fim: local("2026-10-20T01:00") };
      expect(foraDasMetasDoDia([naMeta, madrugada], "2026-10-20", metasDoDia)).toEqual({ minutos: 60, semMeta: false });
    });

    it("tudo nas metas do dia: não há o que mostrar", () => {
      expect(foraDasMetasDoDia([naMeta], "2026-10-20", metasDoDia)).toBeNull();
    });
  });

  describe("Retomar", () => {
    const deHoje = [
      { id: "m-hoje", origemId: "" },
      { id: "copia", origemId: "m-ontem" },
    ];

    it("usa a própria meta quando ela é de hoje", () => {
      expect(metaParaRetomar("m-hoje", deHoje)?.id).toBe("m-hoje");
    });

    it("usa a cópia reprogramada para hoje a partir da meta do lançamento", () => {
      expect(metaParaRetomar("m-ontem", deHoje)?.id).toBe("copia");
    });

    it("sem continuação hoje, ou lançamento sem meta, retoma sem meta", () => {
      expect(metaParaRetomar("m-anteontem", deHoje)).toBeUndefined();
      expect(metaParaRetomar(undefined, deHoje)).toBeUndefined();
      expect(metaParaRetomar("", deHoje)).toBeUndefined();
    });
  });
});

describe("planejamento da semana", () => {
  it("a semana começa na segunda-feira", () => {
    expect(segundaDe("2026-10-19")).toBe("2026-10-19"); // segunda
    expect(segundaDe("2026-10-22")).toBe("2026-10-19"); // quinta
    expect(segundaDe("2026-10-25")).toBe("2026-10-19"); // domingo fecha a semana
    expect(segundaDe("2026-11-01")).toBe("2026-10-26"); // atravessa o mês
  });

  it("as demandas saem das tarefas vinculadas, sem repetir, na ordem dos dias", () => {
    const tarefas = [
      { id: "t1", titulo: "Orçamento solar — Residencial Ipê" },
      { id: "t2", titulo: "Luminárias — Escola Horizonte" },
    ];
    const demandas = demandasDaSemana(
      [
        meta({ id: "a", dia: "2026-10-20", tarefaId: "t2" }),
        meta({ id: "b", dia: "2026-10-19", tarefaId: "t1" }),
        meta({ id: "c", dia: "2026-10-21", tarefaId: "t1" }),
        meta({ id: "d", dia: "2026-10-21", tarefaId: "" }), // capacitação: não é demanda
        meta({ id: "e", dia: "2026-10-22", tarefaId: "apagada" }),
      ],
      tarefas,
    );
    expect(demandas).toEqual(["Orçamento solar — Residencial Ipê", "Luminárias — Escola Horizonte"]);
  });

  it("monta o aviso do planejamento", () => {
    const metas = [meta({ dia: "2026-10-19" }), meta({ dia: "2026-10-19" }), meta({ dia: "2026-10-20" })];
    expect(textoPlanejamento("Paulo Souza", "2026-10-19", metas, ["Solar", "Escola Horizonte"], false)).toEqual({
      titulo: "Planejamento da semana: Paulo Souza",
      mensagem: "19/10 a 25/10 · 3 metas em 2 dias · Demandas: Solar e Escola Horizonte.",
    });
    expect(textoPlanejamento("Paulo Souza", "2026-10-19", [metas[0]], [], true)).toEqual({
      titulo: "Planejamento atualizado: Paulo Souza",
      mensagem: "19/10 a 25/10 · 1 meta em 1 dia.",
    });
    expect(textoPlanejamento("G", "2026-10-19", metas, ["A", "B", "C", "D", "E"], false).mensagem).toContain(
      "Demandas: A, B, C e mais 2.",
    );
  });
});

describe("resumo e textos", () => {
  const metas = [
    meta({ id: "a", status: "completo" }),
    meta({ id: "b", status: "parcial", encaminhamento: "aguardando", observacao: "Sem resposta.", planoAcao: "Cobrar o cliente." }),
    meta({ id: "c", status: "nao_realizado", encaminhamento: "reprogramar", reprogramadaPara: "2026-10-19", planoAcao: "Fazer na segunda." }),
  ];

  it("conta por status e por encaminhamento", () => {
    expect(resumirMetas(metas)).toEqual({
      total: 3, completas: 1, parciais: 1, naoRealizadas: 1, pendentes: 0, canceladas: 0, reprogramadas: 1, aguardando: 1,
    });
  });

  it("concorda o singular", () => {
    expect(textoCumprimento(resumirMetas([meta()]))).toBe("1 de 1 meta concluída");
    expect(textoCumprimento(resumirMetas(metas))).toBe("1 de 3 metas concluídas");
    expect(textoCumprimento(resumirMetas([]))).toBe("Nenhuma meta registrada");
  });

  it("monta o aviso para quem acompanha a equipe", () => {
    expect(textoNotificacao("Paulo Souza", "2026-10-16", metas, 291, 480, false)).toEqual({
      titulo: "Expediente encerrado: Paulo Souza",
      mensagem: "16/10 · 1 de 3 metas concluídas · 1 parcial · 1 não realizada · 4h 51min apontadas de 8h de jornada.",
    });
    expect(textoNotificacao("Paulo Souza", "2026-10-18", [meta()], 90, 0, true).titulo).toBe("Expediente atualizado: Paulo Souza");
  });

  it("gera o texto para colar no grupo", () => {
    const texto = textoResumo({
      nome: "Paulo Souza",
      dia: "2026-10-16",
      diaSemana: "sexta-feira",
      metas,
      horario: "11:01 – 12:03 · 16:13 – 19:44",
      minutosApontadosDia: 273,
      justificativaHorario: "",
    });
    expect(texto).toContain("*Expediente — Paulo Souza — 16/10 (sexta-feira)*");
    expect(texto).toContain("Horário: 11:01 – 12:03 · 16:13 – 19:44 (4h 33min)");
    expect(texto).toContain("Plano de ação: Cobrar o cliente. (aguardando terceiro)");
    expect(texto).toContain("Plano de ação: Fazer na segunda. (reprogramada para 19/10)");
    expect(texto).not.toContain("Observações de horário");
  });

  it("o resumo traz as horas de cada meta que recebeu horas", () => {
    const base = {
      nome: "Paulo Souza",
      dia: "2026-10-16",
      diaSemana: "sexta-feira",
      metas,
      horario: "11:01 – 12:03",
      minutosApontadosDia: 62,
      justificativaHorario: "",
    };
    const texto = textoResumo({ ...base, minutosPorMeta: new Map([["a", 130], ["b", 0]]) });
    expect(texto).toContain("• Fazer orçamento solar do Residencial Ipê — Completo (2h 10min)");
    // Sem horas, sem parêntese: "(0min)" ao lado da meta se leria como acusação.
    expect(texto).toContain("• Fazer orçamento solar do Residencial Ipê — Parcial\n");
    expect(texto).not.toContain("(0min)");
    // Sem o parâmetro, o texto é exatamente o de antes do vínculo.
    expect(textoResumo(base)).toBe(textoResumo({ ...base, minutosPorMeta: new Map() }));
    expect(textoResumo(base)).not.toContain("(2h 10min)");
  });

  it("ordena com as metas herdadas no topo", () => {
    const ordem = ordenarMetas([
      meta({ id: "nova", ordem: 1, criadoEm: "2026-10-19T08:00:00.000Z" }),
      meta({ id: "herdada", ordem: 0, criadoEm: "2026-10-19T09:00:00.000Z" }),
      meta({ id: "segunda", ordem: 2, criadoEm: "2026-10-19T07:00:00.000Z" }),
    ]);
    expect(ordem.map((m) => m.id)).toEqual(["herdada", "nova", "segunda"]);
  });
});
