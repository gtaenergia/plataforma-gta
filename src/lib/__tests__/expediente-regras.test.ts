import { describe, expect, it } from "vitest";
import {
  conferirVinculoMeta,
  copiaTrabalhada,
  demandasDaSemana,
  diaEmSaoPaulo,
  foraDasMetasDoDia,
  intervalosDoDia,
  limitesDoDia,
  metaParaRetomar,
  minutosApontados,
  minutosForaDasMetas,
  minutosPorMeta,
  ordenarMetas,
  resumirMetas,
  segundaDe,
  textoCumprimento,
  textoNotificacao,
  textoPlanejamento,
  textoResumo,
} from "../expediente/regras";
import { ehVariosDias, emAndamentoNoDia, fimDaMeta, metaNoDia, type Meta } from "../expediente/types";

/**
 * As regras que substituem a planilha "Controle de demanda". Os exemplos saem
 * dela: o orçamento do Residencial Ipê feito com o consumo de um mês só e
 * pendente da resposta do cliente, o turno partido em dois blocos.
 */

const meta = (over: Partial<Meta> = {}): Meta => ({
  id: "m1",
  usuarioEmail: "paulo@gta.com",
  dia: "2026-10-16",
  diaFim: "",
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

describe("meta de vários dias", () => {
  const tresDias = meta({ dia: "2026-10-14", diaFim: "2026-10-16", status: "pendente" });

  it("o último dia é o diaFim; sem ele, ou antes do início, é o próprio dia", () => {
    expect(fimDaMeta(tresDias)).toBe("2026-10-16");
    expect(fimDaMeta(meta({ diaFim: "" }))).toBe("2026-10-16");
    expect(fimDaMeta(meta({ dia: "2026-10-16", diaFim: "2026-10-15" }))).toBe("2026-10-16");
    expect(ehVariosDias(tresDias)).toBe(true);
    expect(ehVariosDias(meta({ diaFim: "2026-10-16" }))).toBe(false);
  });

  it("aparece em todos os dias do período, inclusive nas pontas", () => {
    expect(["2026-10-13", "2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"].map((d) => metaNoDia(tresDias, d))).toEqual([
      false, true, true, true, false,
    ]);
  });

  it("fica em andamento até a véspera do último dia; a cancelada, nunca", () => {
    expect(emAndamentoNoDia(tresDias, "2026-10-14")).toBe(true);
    expect(emAndamentoNoDia(tresDias, "2026-10-15")).toBe(true);
    expect(emAndamentoNoDia(tresDias, "2026-10-16")).toBe(false);
    expect(emAndamentoNoDia(meta({ status: "pendente" }), "2026-10-16")).toBe(false);
    expect(emAndamentoNoDia({ ...tresDias, status: "cancelada" }, "2026-10-14")).toBe(false);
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

describe("copiaTrabalhada", () => {
  const copia = meta({ id: "c1", status: "pendente" });

  it("é a classificada ou a que tem horas", () => {
    expect(copiaTrabalhada(copia, new Set())).toBe(false);
    expect(copiaTrabalhada(copia, new Set(["c1"]))).toBe(true);
    expect(copiaTrabalhada({ ...copia, status: "parcial" }, new Set())).toBe(true);
  });
});

describe("horas por meta", () => {
  const meta20 = { usuarioEmail: "paulo@gta.com", dia: "2026-10-20", diaFim: "", status: "pendente" as const };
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

  it("a meta de vários dias recebe horas em qualquer dia do período, e só nele", () => {
    const periodo = { ...meta20, diaFim: "2026-10-22" };
    expect(vinculo({ meta: periodo, inicio: "2026-10-21T12:00:00.000Z" })).toBeNull();
    expect(vinculo({ meta: periodo, inicio: "2026-10-22T12:00:00.000Z" })).toBeNull();
    expect(vinculo({ meta: periodo, inicio: "2026-10-23T12:00:00.000Z" })).toEqual({
      status: 422,
      error: "A meta escolhida é de 20/10 a 22/10; o lançamento começa em 23/10. Escolha uma meta do dia ou deixe sem meta.",
    });
    expect(vinculo({ meta: periodo, inicio: "2026-10-19T12:00:00.000Z" })?.status).toBe(422);
    // O dia encerrado que vale é o último, onde o resultado fica.
    expect(vinculo({ meta: periodo, inicio: "2026-10-21T12:00:00.000Z", diaEncerrado: true })).toEqual({
      status: 409,
      error: "O expediente de 22/10 está encerrado. Reabra-o para vincular horas às metas dele.",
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

  it("conta por status (e o encaminhamento dos registros antigos)", () => {
    expect(resumirMetas(metas)).toEqual({
      total: 3, completas: 1, parciais: 1, naoRealizadas: 1, pendentes: 0, canceladas: 0, reprogramadas: 1, aguardando: 1,
    });
  });

  it("concorda o singular", () => {
    expect(textoCumprimento(resumirMetas([meta()]))).toBe("1 de 1 meta concluída");
    expect(textoCumprimento(resumirMetas(metas))).toBe("1 de 3 metas concluídas");
    expect(textoCumprimento(resumirMetas([]))).toBe("Nenhuma meta registrada");
  });

  it("monta o aviso para quem acompanha a equipe, sem jornada", () => {
    expect(textoNotificacao("Paulo Souza", "2026-10-16", metas, 291, false)).toEqual({
      titulo: "Expediente encerrado: Paulo Souza",
      mensagem: "16/10 · 1 de 3 metas concluídas · 1 parcial · 1 não realizada · 4h 51min apontadas.",
    });
    expect(textoNotificacao("Paulo Souza", "2026-10-18", [meta()], 90, true).titulo).toBe("Expediente atualizado: Paulo Souza");
  });

  // O encerramento não exige mais o resultado: a meta sem resultado sai como
  // pendente, e a de vários dias que continua conta à parte.
  it("o aviso diz as pendentes e as metas de vários dias em andamento", () => {
    const comPendencias = [
      meta({ id: "a", status: "completo" }),
      meta({ id: "p", status: "pendente" }),
      meta({ id: "v", status: "pendente", dia: "2026-10-15", diaFim: "2026-10-19" }),
    ];
    expect(textoNotificacao("Paulo Souza", "2026-10-16", comPendencias, 60, false).mensagem).toBe(
      "16/10 · 1 de 2 metas concluídas · 1 pendente · 1 em andamento (vários dias) · 1h apontadas.",
    );
    // Só a de vários dias, ainda em curso: nada de "Nenhuma meta registrada".
    expect(textoNotificacao("Paulo Souza", "2026-10-16", [comPendencias[2]], 0, false).mensagem).toBe(
      "16/10 · 1 em andamento (vários dias) · 0min apontadas.",
    );
    // No último dia, a meta de vários dias entra na conta como as outras.
    expect(textoNotificacao("Paulo Souza", "2026-10-19", [comPendencias[2]], 0, false).mensagem).toBe(
      "19/10 · 0 de 1 meta concluída · 1 pendente · 0min apontadas.",
    );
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
    // Sem o encaminhamento: só o plano de ação escrito.
    expect(texto).toContain("Plano de ação: Cobrar o cliente.\n");
    expect(texto).toContain("Plano de ação: Fazer na segunda.");
    expect(texto).not.toContain("reprogramada para");
    expect(texto).not.toContain("aguardando terceiro");
    expect(texto).not.toContain("Observações de horário");
  });

  it("no resumo, a meta de vários dias aparece em andamento até o último dia", () => {
    const base = { nome: "Paulo Souza", diaSemana: "quinta-feira", horario: "", minutosApontadosDia: 0, justificativaHorario: "" };
    const longa = meta({ id: "v", status: "pendente", dia: "2026-10-15", diaFim: "2026-10-19", descricao: "Levantamento da subestação" });
    expect(textoResumo({ ...base, dia: "2026-10-15", metas: [longa] })).toContain("• Levantamento da subestação — Em andamento até 19/10");
    expect(textoResumo({ ...base, dia: "2026-10-19", metas: [{ ...longa, status: "completo" }] })).toContain(
      "• Levantamento da subestação — Completo",
    );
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

describe("fim de semana na visão da equipe (horário flexível)", () => {
  // Semana de segunda 07/12 a domingo 13/12/2026.
  const SEGUNDA = "2026-12-07";

  it("diasVisiveisDaSemana: segunda a sexta sempre; sábado e domingo só com atividade", async () => {
    const { diasVisiveisDaSemana } = await import("@/lib/expediente/regras");
    expect(diasVisiveisDaSemana(SEGUNDA, () => false)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"]);
    expect(diasVisiveisDaSemana(SEGUNDA, (d) => d === "2026-12-12")).toEqual([
      "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12",
    ]);
    expect(diasVisiveisDaSemana(SEGUNDA, () => true)).toHaveLength(7);
  });

  it("minutosDaSemana: as horas do sábado e do domingo entram no total; o dia encerrado vale pelo que foi enviado", async () => {
    const { minutosDaSemana } = await import("@/lib/expediente/regras");
    const lanc = (id: string, inicio: string, fim: string) =>
      ({ id, usuarioEmail: "ana@gta.com", descricao: "", cliente: "", categoria: "", tags: [], inicio, fim, criadoEm: inicio, atualizadoEm: fim });
    const entradas = [
      lanc("seg", "2026-12-07T11:00:00.000Z", "2026-12-07T19:00:00.000Z"), // 8h na segunda
      lanc("sab", "2026-12-12T12:00:00.000Z", "2026-12-12T16:00:00.000Z"), // 4h no sábado
      lanc("dom", "2026-12-13T13:00:00.000Z", "2026-12-13T15:30:00.000Z"), // 2h30 no domingo
    ];
    expect(minutosDaSemana([], entradas, SEGUNDA, new Date("2026-12-15T12:00:00.000Z"))).toBe(8 * 60 + 4 * 60 + 150);
    // Segunda encerrada com 7h30 enviadas: vale a fotografia, não o lançamento.
    const encerrada = {
      usuarioEmail: "ana@gta.com", dia: "2026-12-07", encerradoEm: "2026-12-07T21:00:00.000Z", encerramentos: 1, justificativaHorario: "",
      minutosApontados: 450, minutosJornada: 0, atualizadoEm: "2026-12-07T21:00:00.000Z",
    };
    expect(minutosDaSemana([encerrada], entradas, SEGUNDA, new Date("2026-12-15T12:00:00.000Z"))).toBe(450 + 4 * 60 + 150);
    // Lançamento de outra semana não entra.
    expect(minutosDaSemana([], [lanc("fora", "2026-12-14T11:00:00.000Z", "2026-12-14T13:00:00.000Z")], SEGUNDA)).toBe(0);
  });
});
