import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { cumprimentoDoPlanejado, desfechosDoPlanejado } from "@/lib/expediente/regras";
import { montarRelatorioSemana, textoPeriodo, type EntradaRelatorio } from "@/lib/expediente/relatorio";
import { definicaoRelatorioPdf, limparTexto } from "@/lib/expediente/relatorio-pdf";
import type { AlteracaoPlano, DiaExpediente, Meta, PlanoSemana } from "@/lib/expediente/types";
import type { TimeEntry } from "@/lib/tracker/types";

/**
 * A exportação da semana em PDF: o que cada pessoa planejou e o que foi feito
 * até o momento da geração. As contas são as das telas (mesmas funções de
 * `regras.ts`); aqui, o desfecho de cada item do planejado e os textos que vão
 * para o arquivo.
 *
 * Com GERAR_RELATORIO=1, grava o PDF em data/_relatorio-teste/ para conferência
 * visual (data/ fica fora do git).
 */

const SEG = "2026-11-23";
const HOJE = "2026-11-26"; // quinta: segunda a quarta já passaram, sexta ainda não chegou
const AGORA = new Date("2026-11-26T18:20:00.000Z"); // 15:20 em São Paulo
const ANA = "ana@gta.com";
const BRUNO = "bruno@gta.com";

let seq = 0;
function meta(over: Partial<Meta> & Pick<Meta, "id" | "dia" | "descricao">): Meta {
  seq++;
  return {
    usuarioEmail: ANA, diaFim: "", ordem: seq, tarefaId: "", status: "pendente", observacao: "", motivo: "", planoAcao: "",
    encaminhamento: "", reprogramadaPara: "", origemId: "", reprogramadaDe: "", reprogramacoes: 0,
    criadoEm: "2026-11-23T10:00:00.000Z", atualizadoEm: "2026-11-23T10:00:00.000Z", ...over,
  } as Meta;
}
const item = (m: Meta) => ({ metaId: m.id, dia: m.dia, descricao: m.descricao, tarefaId: m.tarefaId });
const dia = (d: string, over: Partial<DiaExpediente> = {}): DiaExpediente => ({
  usuarioEmail: ANA, dia: d, encerradoEm: `${d}T21:00:00.000Z`, encerramentos: 1, justificativaHorario: "",
  minutosApontados: 480, minutosJornada: 480, atualizadoEm: `${d}T21:00:00.000Z`, ...over,
});
const entrada = (id: string, metaId: string, inicio: string, fim: string, email = ANA): TimeEntry => ({
  id, usuarioEmail: email, descricao: "", metaId, cliente: "", categoria: "", tags: [], inicio, fim, criadoEm: inicio, atualizadoEm: fim,
});

// ---- a semana de Ana, com cada desfecho possível do planejado
const levantamento = meta({ id: "m1", dia: "2026-11-23", descricao: "Levantamento de cargas", tarefaId: "t1", status: "completo" });
const orcamento = meta({
  id: "m2", dia: "2026-11-23", descricao: "Orçamento solar", status: "parcial", motivo: "urgencia",
  observacao: "Visita técnica urgente à tarde.", planoAcao: "Concluir na terça.", encaminhamento: "reprogramar", reprogramadaPara: "2026-11-24",
});
const orcamentoCopia = meta({
  id: "m2c", dia: "2026-11-24", descricao: "Orçamento solar", status: "completo", origemId: "m2", reprogramadaDe: "2026-11-23", reprogramacoes: 1,
});
const vistoria = meta({ id: "m3", dia: "2026-11-24", descricao: "Vistoria na obra", status: "cancelada", motivo: "cliente", observacao: "Pedido do gestor do contrato." });
const relatorio = meta({ id: "m4", dia: "2026-11-25", descricao: "Relatório mensal" }); // levada para a semana seguinte
const memorial = meta({ id: "m6", dia: "2026-11-25", descricao: "Memorial descritivo" }); // quarta, dia não encerrado
const treinamento = meta({ id: "m7", dia: "2026-11-26", descricao: "Treinamento da equipe" }); // hoje
const revisao = meta({ id: "m5", dia: "2026-11-27", descricao: "Revisão do projeto" }); // sexta
const urgente = meta({ id: "m8", dia: "2026-11-24", descricao: "Atendimento urgente", status: "completo", criadoEm: "2026-11-24T13:00:00.000Z" });

const plano: PlanoSemana = {
  usuarioEmail: ANA, semana: SEG, enviadoEm: "2026-11-23T11:30:00.000Z", envios: 1, metas: 7,
  itens: [levantamento, orcamento, vistoria, relatorio, memorial, treinamento, revisao].map(item),
  referenciaEm: "2026-11-23T11:30:00.000Z", atualizadoEm: "2026-11-23T11:30:00.000Z",
};

const alteracoes: AlteracaoPlano[] = [
  {
    id: "a1", usuarioEmail: ANA, metaId: "m3", tipo: "cancelamento", diaDe: "2026-11-24", diaPara: "", descricao: "Vistoria na obra",
    motivo: "cliente", detalhe: "Pedido do gestor do contrato.", noPlano: true, criadoEm: "2026-11-24T12:00:00.000Z",
  },
  {
    id: "a2", usuarioEmail: ANA, metaId: "m4", tipo: "mudanca_dia", diaDe: "2026-11-25", diaPara: "2026-12-01", descricao: "Relatório mensal",
    motivo: "urgencia", detalhe: "", noPlano: true, criadoEm: "2026-11-25T19:00:00.000Z",
  },
];

const metasAna = [levantamento, orcamento, orcamentoCopia, vistoria, memorial, treinamento, revisao, urgente];
const metasBruno = [
  meta({ id: "b1", usuarioEmail: BRUNO, dia: "2026-11-23", descricao: "Revisar a planilha", status: "completo" }),
  meta({ id: "b2", usuarioEmail: BRUNO, dia: "2026-11-26", descricao: "Atualizar o manual" }),
];

const entrada_: EntradaRelatorio = {
  segunda: SEG,
  agora: AGORA,
  hoje: HOJE,
  escopo: "equipe",
  pessoas: [{ email: ANA, nome: "Ana Souza" }, { email: BRUNO, nome: "Bruno Lima" }],
  dados: {
    metas: [...metasAna, ...metasBruno],
    dias: [dia("2026-11-23"), dia("2026-11-24", { minutosApontados: 420, justificativaHorario: "Saída antecipada combinada." }), dia("2026-11-23", { usuarioEmail: BRUNO })],
    semanas: [plano],
    alteracoes,
  },
  entradas: [
    entrada("e1", "m1", "2026-11-23T11:00:00.000Z", "2026-11-23T15:00:00.000Z"),
    entrada("e2", "m2", "2026-11-23T16:00:00.000Z", "2026-11-23T18:00:00.000Z"),
    entrada("e3", "m2c", "2026-11-24T11:00:00.000Z", "2026-11-24T14:30:00.000Z"),
    entrada("e4", "m7", "2026-11-26T11:00:00.000Z", "2026-11-26T13:00:00.000Z"),
    // O cronômetro em andamento conta até o momento da geração.
    { ...entrada("e5", "m7", "2026-11-26T17:20:00.000Z", ""), fim: undefined },
  ],
  tarefas: [{ id: "t1", titulo: "Projeto elétrico — Residencial Ipê" }],
  // A formatação do cabeçalho e dos registros não pode depender da máquina (a CI roda em UTC).
  fuso: "America/Sao_Paulo",
};

/** Uma pessoa só, com as metas, o plano e as alterações dados — para os casos isolados. */
function soAna(metas: Meta[], itens: Meta[], alts: AlteracaoPlano[] = [], extra: Partial<EntradaRelatorio> = {}) {
  return montarRelatorioSemana({
    ...entrada_,
    escopo: "pessoa",
    pessoas: [{ email: ANA, nome: "Ana Souza" }],
    dados: { ...entrada_.dados, metas, semanas: [{ ...plano, itens: itens.map(item) }], alteracoes: alts },
    entradas: [],
    ...extra,
  }).pessoas[0];
}

const req = createRequire(import.meta.url);
const LOGO = `data:image/png;base64,${fs.readFileSync(path.join(process.cwd(), "public/brand/gta-logo.png")).toString("base64")}`;
function imprimir(def: unknown) {
  const Printer = req("pdfmake/src/printer");
  const vfs = req("pdfmake/build/vfs_fonts");
  const f = (n: string) => Buffer.from(vfs[n], "base64");
  const printer = new Printer({ Roboto: { normal: f("Roboto-Regular.ttf"), bold: f("Roboto-Medium.ttf"), italics: f("Roboto-Italic.ttf"), bolditalics: f("Roboto-MediumItalic.ttf") } });
  return printer.createPdfKitDocument(def);
}
async function paraBuffer(doc: { on: (e: string, f: (c?: Buffer) => void) => void; end: () => void }): Promise<Buffer> {
  const partes: Buffer[] = [];
  doc.on("data", (c) => partes.push(c!));
  await new Promise<void>((ok) => {
    doc.on("end", () => ok());
    doc.end();
  });
  return Buffer.concat(partes);
}
/** O texto de cada linha desenhada, página a página — o que o pdfmake de fato pôs no arquivo. */
type Pagina = { items: { type: string; item: { inlines?: { text: string }[] } }[] };
const linhasDesenhadas = (doc: { _pdfMakePages: Pagina[] }) =>
  doc._pdfMakePages.flatMap((p) => p.items.filter((i) => i.type === "line").map((i) => (i.item.inlines ?? []).map((x) => x.text).join("")));

describe("desfechosDoPlanejado", () => {
  const desfechos = desfechosDoPlanejado(plano, metasAna, alteracoes)!;
  const de = (id: string) => desfechos.find((d) => d.item.metaId === id)!;

  it("segue a cadeia da reprogramação e diz onde a meta foi concluída", () => {
    expect(de("m1")).toMatchObject({ concluida: true, concluidaEm: "2026-11-23", cadeia: ["m1"] });
    expect(de("m2")).toMatchObject({ concluida: true, concluidaEm: "2026-11-24", cadeia: ["m2", "m2c"] });
    expect(de("m2").desfecho?.id).toBe("m2c");
  });

  it("cancelada e levada para outra semana continuam na conta (sem força maior desde 12/2026)", () => {
    expect(de("m3")).toMatchObject({ concluida: false, motivo: "cliente", desconsiderada: false });
    expect(de("m4")).toMatchObject({ desfecho: null, levadaPara: "2026-12-01", motivo: "urgencia", desconsiderada: false, cadeia: [] });
  });

  it("o cumprimento do planejado é a contagem dos desfechos", () => {
    const c = cumprimentoDoPlanejado(plano, metasAna, alteracoes)!;
    expect(c).toMatchObject({ planejadas: 7, concluidas: 2, desconsideradas: 0, base: 7, porMotivo: {} });
  });

  it("a cópia \"Lançada por engano\" não continua a cadeia", () => {
    const m = meta({ id: "e1", dia: "2026-11-24", descricao: "Laudo", status: "parcial", encaminhamento: "reprogramar", reprogramadaPara: "2026-11-25" });
    const engano = meta({ id: "e1x", dia: "2026-11-25", descricao: "Laudo", origemId: "e1", status: "cancelada", motivo: "engano" });
    const sozinha = desfechosDoPlanejado({ ...plano, itens: [item(m)] }, [m, engano], [])!;
    expect(sozinha[0]).toMatchObject({ cadeia: ["e1"], concluida: false });
    expect(sozinha[0].desfecho?.id).toBe("e1");
    // A duplicata por engano ao lado da cópia que foi concluída: vale a concluída.
    const boa = meta({ id: "e1c", dia: "2026-11-25", descricao: "Laudo", origemId: "e1", status: "completo" });
    const duas = desfechosDoPlanejado({ ...plano, itens: [item(m)] }, [m, boa, engano], [])!;
    expect(duas[0]).toMatchObject({ cadeia: ["e1", "e1c"], concluida: true, concluidaEm: "2026-11-25" });
  });

  it("sem referência não há planejado", () => {
    expect(desfechosDoPlanejado(null, metasAna, alteracoes)).toBeNull();
    expect(desfechosDoPlanejado({ ...plano, referenciaEm: "" }, metasAna, alteracoes)).toBeNull();
  });
});

describe("montarRelatorioSemana", () => {
  const r = montarRelatorioSemana(entrada_);
  const ana = r.pessoas.find((p) => p.nome === "Ana Souza")!;
  const bruno = r.pessoas.find((p) => p.nome === "Bruno Lima")!;
  const linha = (descricao: string) => ana.planejado!.find((l) => l.descricao === descricao)!;

  it("cabeçalho com o período, o escopo e o instante da geração (horário de São Paulo)", () => {
    expect(r.titulo).toBe("Semana de 23/11 a 29/11/2026");
    expect(r.escopo).toBe("Toda a equipe");
    expect(r.situacaoEm).toBe("26/11/2026 às 15:20");
    expect(r.arquivo).toBe("Expediente - semana de 23-11 a 29-11-2026 - Toda a equipe - situação em 26-11 15h20");
    expect(r.arquivo).not.toMatch(/[<>:"/\\|?*]/);
  });

  it("o planejado item a item, com a situação até agora", () => {
    expect(ana.planejado!.map((l) => [l.dia, l.descricao, l.selo.texto])).toEqual([
      ["Seg 23/11", "Levantamento de cargas", "Concluída"],
      ["Seg 23/11", "Orçamento solar", "Concluída"],
      ["Ter 24/11", "Vistoria na obra", "Cancelada"],
      ["Qua 25/11", "Relatório mensal", "Levada para outra semana"],
      ["Qua 25/11", "Memorial descritivo", "Pendente"],
      ["Qui 26/11", "Treinamento da equipe", "Em andamento"],
      ["Sex 27/11", "Revisão do projeto", "Prevista"],
    ]);
    expect(linha("Levantamento de cargas")).toMatchObject({ detalhe: "No dia planejado", tarefa: "Projeto elétrico — Residencial Ipê", horas: "4h" });
    // As horas da meta e da cópia somam: é o mesmo trabalho.
    expect(linha("Orçamento solar")).toMatchObject({ detalhe: "Em Ter 24/11, depois de reprogramada", horas: "5h 30min" });
    expect(linha("Vistoria na obra").detalhe).toBe("Solicitação do cliente · Motivo: Pedido do gestor do contrato.");
    expect(linha("Relatório mensal").detalhe).toBe("Para Ter 01/12 · Demanda urgente");
    expect(linha("Memorial descritivo").detalhe).toBe("Sem resultado indicado");
    // O cronômetro em andamento conta até o instante da geração: 2h + 1h.
    expect(linha("Treinamento da equipe").horas).toBe("3h");
  });

  it("indicadores e a linha do planejado batem com as contas da tela", () => {
    expect(ana.indicadores.map((i) => [i.rotulo, i.valor, i.sub])).toEqual([
      ["Cumprimento do planejado", "2 de 7", "Metas planejadas concluídas"],
      ["Metas concluídas", "3 de 4", "Entre as já classificadas"],
      ["Horas apontadas", "18h", undefined],
      ["Dias encerrados", "2 de 4", "Dias com metas ou horas até hoje"],
    ]);
    expect(ana.resumoPlanejado).toBe("Planejado: 7 metas · 2 concluídas · 1 não planejada");
    expect(ana.planejamento).toBe("Planejamento enviado em 23/11 às 08:30. Planejado fixo desde 24/11.");
  });

  it("a meta não planejada aparece à parte e marcada no dia", () => {
    expect(ana.naoPlanejadas.map((l) => [l.descricao, l.selo.texto])).toEqual([["Atendimento urgente", "Completo"]]);
    const terca = ana.dias.find((d) => d.dia === "2026-11-24")!;
    expect(terca.metas.find((m) => m.descricao === "Atendimento urgente")!.marcas).toContain("Não planejada");
    expect(terca.justificativa).toBe("Saída antecipada combinada.");
    expect(terca.situacao).toEqual({ texto: "Encerrado", tom: "ok" });
  });

  it("dia a dia: observação, plano de ação, cancelada e saída do dia", () => {
    const segunda = ana.dias.find((d) => d.dia === "2026-11-23")!;
    const parcial = segunda.metas.find((m) => m.descricao === "Orçamento solar")!;
    expect(parcial).toMatchObject({
      observacao: "Demanda urgente: Visita técnica urgente à tarde.",
      planoAcao: "Concluir na terça.",
      selo: { texto: "Parcial", tom: "alerta" },
    });
    const terca = ana.dias.find((d) => d.dia === "2026-11-24")!;
    const copia = terca.metas.find((m) => m.descricao === "Orçamento solar")!;
    expect(copia.marcas).toContain("Reprogramada de 23/11");
    const cancelada = terca.metas.find((m) => m.descricao === "Vistoria na obra")!;
    expect(cancelada.cancelada).toBe(true);
    expect(cancelada.observacao).toBe("Solicitação do cliente · registrada às 09:00 · Motivo: Pedido do gestor do contrato.");
    const quarta = ana.dias.find((d) => d.dia === "2026-11-25")!;
    expect(quarta.saidas).toEqual([{ descricao: "Relatório mensal", texto: "Levada para Ter 01/12, fora desta semana · Demanda urgente" }]);
    expect(quarta.situacao).toEqual({ texto: "Não encerrado", tom: "alerta" });
  });

  it("alterações no planejamento fixo, da mais recente para a mais antiga", () => {
    expect(ana.alteracoes.map((a) => [a.quando, a.descricao, a.mudanca, a.motivo, a.antecedencia?.texto])).toEqual([
      ["25/11 às 16:00", "Relatório mensal", "De Qua 25/11 para Ter 01/12", "Demanda urgente", "No dia"],
      ["24/11 às 09:00", "Vistoria na obra", "Cancelada", "Solicitação do cliente · Pedido do gestor do contrato.", "No dia"],
    ]);
  });

  it("quem não enviou o planejamento: sem tabela do planejado, com o dia a dia", () => {
    expect(bruno.planejado).toBeNull();
    expect(bruno.planejamento).toBe("Planejamento não enviado.");
    expect(bruno.indicadores[0]).toMatchObject({ valor: "—", sub: "Sem planejamento enviado" });
    expect(bruno.dias.map((d) => d.metas.map((m) => m.descricao)).flat()).toEqual(["Revisar a planilha", "Atualizar o manual"]);
  });

  it("resumo da equipe: os mesmos números do painel", () => {
    const e = r.equipe!;
    expect(e.indicadores.map((i) => [i.rotulo, i.valor, i.sub ?? ""])).toEqual([
      // O denominador são os dias com metas ou horas, e não uma jornada deduzida.
      ["Encerramentos até ontem", "3 de 4", ""],
      ["Cumprimento do planejado", "2 de 7", "Metas planejadas concluídas"],
      ["Pendentes de dias passados", "1", ""],
      ["Horas apontadas", "26h", ""],
    ]);
    expect(e.linhas.map((l) => [l.nome, l.planejamento.texto, l.cumprimento])).toEqual([
      ["Ana Souza", "Enviado", "2 de 7 (29%)"],
      ["Bruno Lima", "Não enviado", "—"],
    ]);
    expect(e.situacao[0].celulas.map((c) => c.texto)).toEqual(["1 de 2", "2 de 2", "Não encerrado", "Em andamento", "1 planejada"]);
  });

  it("horas do fim de semana sem meta: o sábado vira coluna e entra no total de quem trabalhou", () => {
    // Bruno completou a semana no sábado, sem meta lançada. Gerado na segunda seguinte.
    const SABADO = "2026-11-28";
    const r2 = montarRelatorioSemana({
      ...entrada_,
      hoje: "2026-11-30",
      agora: new Date("2026-11-30T15:00:00.000Z"),
      // Sem o cronômetro aberto desde quinta: na segunda seguinte ele já cobriria o fim de semana inteiro.
      entradas: [...entrada_.entradas.filter((x) => x.fim), entrada("e9", "", "2026-11-28T12:00:00.000Z", "2026-11-28T16:00:00.000Z", BRUNO)],
    });
    const e = r2.equipe!;
    expect(e.dias.map((d) => d.dia)).toEqual(["2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", SABADO]);
    const sabado = e.dias.findIndex((d) => d.dia === SABADO);
    const bruno = e.situacao.find((x) => x.nome === "Bruno Lima")!;
    expect(bruno.celulas[sabado]).toEqual({ tom: null, texto: "", detalhe: "4h" });
    // A segunda encerrada (8h enviadas) mais as 4h do sábado.
    expect(e.linhas.find((l) => l.nome === "Bruno Lima")!.horas).toBe("12h");
    // O domingo, sem nada, continua fora.
    expect(e.dias.some((d) => d.dia === "2026-11-29")).toBe(false);
    // Na seção do Bruno, o sábado aparece com as horas.
    const secao = r2.pessoas.find((p) => p.nome === "Bruno Lima")!;
    expect(secao.dias.find((d) => d.rotulo.startsWith("Sábado"))).toMatchObject({ horas: "4h" });
  });

  it("hoje, sem metas e sem horas, a célula fica vazia como no painel (o dia ainda está em curso)", () => {
    const CAIO = "caio@gta.com";
    const comCaio = montarRelatorioSemana({
      ...entrada_,
      pessoas: [...entrada_.pessoas, { email: CAIO, nome: "Caio Rocha" }],
    });
    const caio = comCaio.equipe!.situacao.find((s) => s.nome === "Caio Rocha")!;
    const hoje = comCaio.equipe!.dias.findIndex((d) => d.dia === HOJE);
    expect(caio.celulas[hoje]).toEqual({ tom: null, texto: "", detalhe: "" });
  });

  it("pendentes de dias passados: a de vários dias só conta depois do último dia", () => {
    const terminou = meta({ id: "pa1", dia: "2026-11-23", diaFim: "2026-11-24", descricao: "Cotação" });
    const emCurso = meta({ id: "pa2", dia: "2026-11-24", diaFim: "2026-11-27", descricao: "Memorial de cálculo" });
    const comResultado = meta({ id: "pa3", dia: "2026-11-23", descricao: "Croqui", status: "parcial" });
    const r = montarRelatorioSemana({ ...entrada_, dados: { ...entrada_.dados, metas: [...entrada_.dados.metas, terminou, emCurso, comResultado] } });
    expect(r.equipe!.pendentes.map((a) => [a.nome, a.dia, a.descricao, a.selo.texto])).toEqual([
      ["Ana Souza", "23/11 a 24/11", "Cotação", "Pendente"],
      ["Ana Souza", "25/11", "Memorial descritivo", "Pendente"],
    ]);
    expect(r.equipe!.indicadores[2]).toMatchObject({ rotulo: "Pendentes de dias passados", valor: "2", tom: "alerta" });
  });

  it("de uma pessoa só: sem resumo da equipe", () => {
    const so = montarRelatorioSemana({ ...entrada_, escopo: "pessoa", pessoas: [{ email: ANA, nome: "Ana Souza" }] });
    expect(so.equipe).toBeNull();
    expect(so.escopo).toBe("Ana Souza");
    expect(so.pessoas.map((p) => p.nome)).toEqual(["Ana Souza"]);
  });

  it("planejada que ficou parcial e foi reprogramada: diz o que houve e para onde foi", () => {
    const parcial = meta({
      id: "p1", dia: "2026-11-25", descricao: "Ensaio do quadro", status: "parcial", motivo: "tempo",
      observacao: "Faltou o megômetro.", planoAcao: "Terminar na sexta.", encaminhamento: "reprogramar", reprogramadaPara: "2026-11-27",
    });
    const copia = meta({ id: "p1c", dia: "2026-11-27", descricao: "Ensaio do quadro", origemId: "p1", reprogramadaDe: "2026-11-25", reprogramacoes: 1 });
    const so = montarRelatorioSemana({
      ...entrada_,
      escopo: "pessoa",
      pessoas: [{ email: ANA, nome: "Ana Souza" }],
      dados: { ...entrada_.dados, metas: [parcial, copia], semanas: [{ ...plano, itens: [item(parcial)] }], alteracoes: [] },
      entradas: [],
    });
    expect(so.pessoas[0].planejado).toEqual([
      expect.objectContaining({ selo: { texto: "Prevista", tom: "neutro" }, detalhe: "Parcial em 25/11, reprogramada para Sex 27/11" }),
    ]);
  });

  it("planejada não realizada ou parcial: o motivo aparece, e as duas contam no cumprimento", () => {
    const clima = meta({
      id: "f1", dia: "2026-11-24", descricao: "Medição de aterramento", status: "nao_realizado", motivo: "clima",
      observacao: "Chuva.", planoAcao: "Medir com o solo seco.", encaminhamento: "reprogramar", reprogramadaPara: "2026-11-30",
    });
    const tempo = meta({
      id: "f2", dia: "2026-11-24", descricao: "Lista de materiais", status: "parcial", motivo: "tempo",
      observacao: "Faltou tempo.", planoAcao: "Terminar na sexta.", encaminhamento: "aguardando",
    });
    const ana = soAna([clima, tempo], [clima, tempo]);
    expect(ana.planejado!.map((l) => [l.selo.texto, l.selo.tom, l.detalhe])).toEqual([
      ["Não realizado", "falha", "Condição climática"],
      ["Parcial", "alerta", "Tempo insuficiente"],
    ]);
    expect(ana.indicadores[0]).toMatchObject({ valor: "0 de 2", sub: "Metas planejadas concluídas" });
    expect(ana.resumoPlanejado).toBe("Planejado: 2 metas · 0 concluídas");
  });

  it("remanejada dentro da semana: concluída em outro dia, ou ainda por vir", () => {
    const vistoria = meta({ id: "r1", dia: "2026-11-26", descricao: "Vistoria", status: "completo" });
    const visita = meta({ id: "r2", dia: "2026-11-27", descricao: "Visita ao cliente" });
    const planejadoEm = (m: Meta, dia: string) => ({ ...m, dia });
    const mudanca = (m: Meta, de: string, para: string): AlteracaoPlano => ({
      id: `a-${m.id}`, usuarioEmail: ANA, metaId: m.id, tipo: "mudanca_dia", diaDe: de, diaPara: para, descricao: m.descricao,
      motivo: "clima", detalhe: "", noPlano: true, criadoEm: `${de}T12:00:00.000Z`,
    });
    const ana = soAna(
      [vistoria, visita],
      [planejadoEm(vistoria, "2026-11-24"), planejadoEm(visita, "2026-11-25")],
      [mudanca(vistoria, "2026-11-24", "2026-11-26"), mudanca(visita, "2026-11-25", "2026-11-27")],
    );
    expect(ana.planejado!.map((l) => [l.descricao, l.selo.texto, l.detalhe])).toEqual([
      ["Vistoria", "Concluída", "Em Qui 26/11, em outro dia"],
      ["Visita ao cliente", "Prevista", "Agora em Sex 27/11"],
    ]);
    const terca = ana.dias.find((d) => d.dia === "2026-11-24")!;
    expect(terca.saidas).toEqual([{ descricao: "Vistoria", texto: "Remanejada para Qui 26/11 · Condição climática" }]);
    const quinta = ana.dias.find((d) => d.dia === "2026-11-26")!;
    expect(quinta.metas[0].marcas).toContain("Remanejada de 24/11 · Condição climática");
  });

  it("cadeia de duas reprogramações: diz o último desfecho e quantas foram", () => {
    const m = meta({ id: "c0", dia: "2026-11-23", descricao: "Laudo", status: "nao_realizado", encaminhamento: "reprogramar", reprogramadaPara: "2026-11-24", planoAcao: "x", observacao: "x" });
    const c1 = meta({ id: "c1", dia: "2026-11-24", descricao: "Laudo", origemId: "c0", status: "parcial", encaminhamento: "reprogramar", reprogramadaPara: "2026-11-25", planoAcao: "x", observacao: "x", reprogramacoes: 1 });
    const c2 = meta({ id: "c2", dia: "2026-11-25", descricao: "Laudo", origemId: "c1", reprogramacoes: 2 });
    const ana = soAna([m, c1, c2], [m]);
    expect(ana.planejado![0]).toMatchObject({
      selo: { texto: "Pendente", tom: "alerta" },
      detalhe: "Parcial em 24/11, reprogramada para Qua 25/11 (2 reprogramações) · Sem resultado indicado",
    });
  });

  it("a cópia reprogramada que saiu da semana: o texto diz para onde foi", () => {
    const m = meta({
      id: "o1", dia: "2026-11-23", descricao: "Orçamento", status: "parcial", motivo: "tempo", observacao: "x", planoAcao: "x",
      encaminhamento: "reprogramar", reprogramadaPara: "2026-11-24",
    });
    // A cópia (o1c) foi levada de 24/11 para 30/11 — não está nas metas desta semana.
    const saiu: AlteracaoPlano = {
      id: "ao1", usuarioEmail: ANA, metaId: "o1c", tipo: "mudanca_dia", diaDe: "2026-11-24", diaPara: "2026-11-30", descricao: "Orçamento",
      motivo: "clima", detalhe: "", noPlano: true, criadoEm: "2026-11-24T12:00:00.000Z",
    };
    const ana = soAna([m], [m], [saiu]);
    expect(ana.planejado![0].detalhe).toBe("Reprogramada para 24/11 (Tempo insuficiente) e depois levada para Seg 30/11 · Condição climática");
  });

  it("planejamento enviado sem referência: não se contradiz", () => {
    const ana = soAna([levantamento], [levantamento], [], {
      dados: { ...entrada_.dados, metas: [levantamento], semanas: [{ ...plano, referenciaEm: "" }], alteracoes: [] },
    });
    expect(ana).toMatchObject({ planejado: null, semReferencia: true });
    expect(ana.planejamento).toMatch(/^Planejamento enviado em/);
    expect(ana.indicadores[0]).toMatchObject({ valor: "—", sub: "Sem referência para comparar" });
  });

  it("período que vira o ano leva o ano nas duas pontas", () => {
    expect(textoPeriodo("2026-12-28")).toBe("28/12/2026 a 03/01/2027");
  });
});

describe("definicaoRelatorioPdf", () => {
  const r = montarRelatorioSemana(entrada_);
  const def = definicaoRelatorioPdf(r, LOGO) as {
    content: Record<string, unknown>[];
    footer: (p: number, t: number) => unknown;
    header: () => unknown;
  };

  it("cada pessoa começa numa página nova, com o nome no título", () => {
    expect(JSON.stringify(def.content)).toContain("Resumo da equipe");
    const quebras = def.content.filter((n) => n.pageBreak === "before") as { stack: { text: string }[] }[];
    expect(quebras.map((q) => q.stack[0].text)).toEqual(["Ana Souza", "Bruno Lima"]);
  });

  it("rodapé com o instante da geração e a numeração; cabeçalho com o período", () => {
    expect(JSON.stringify(def.footer(2, 5))).toContain("Página 2 de 5");
    expect(JSON.stringify(def.footer(2, 5))).toContain("Situação em 26/11/2026 às 15:20");
    expect(JSON.stringify(def.header())).toContain("Semana de 23/11 a 29/11/2026");
  });

  it("o pdfmake aceita e desenha as duas versões (equipe e uma pessoa)", async () => {
    const pessoa = montarRelatorioSemana({ ...entrada_, escopo: "pessoa", pessoas: [{ email: ANA, nome: "Ana Souza" }] });
    for (const rel of [r, pessoa]) {
      const pdf = await paraBuffer(imprimir(definicaoRelatorioPdf(rel, LOGO)));
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.length).toBeGreaterThan(10_000);
    }
  }, 60_000);

  it("um dia mais alto que a página continua na seguinte — nenhuma meta some", async () => {
    // No pdfmake 0.2.23, um bloco inquebrável mais alto que a página é descartado
    // sem erro: com 8 metas assim, o dia inteiro sumia do arquivo.
    const longo = "Texto de observação bem detalhado sobre o que aconteceu na obra e o que falta fazer. ".repeat(6);
    const metas = Array.from({ length: 8 }, (_, i) =>
      meta({
        id: `l${i}`, dia: "2026-11-23", descricao: `Meta longa ${i + 1}`, status: "parcial", motivo: "tempo",
        observacao: longo, planoAcao: longo, encaminhamento: "aguardando",
      }),
    );
    const rel = montarRelatorioSemana({
      ...entrada_,
      escopo: "pessoa",
      pessoas: [{ email: ANA, nome: "Ana Souza" }],
      dados: { ...entrada_.dados, metas, semanas: [], alteracoes: [] },
      entradas: [],
    });
    const doc = imprimir(definicaoRelatorioPdf(rel, LOGO));
    await paraBuffer(doc);
    const linhas = linhasDesenhadas(doc);
    const desenhado = (t: string) => linhas.some((l) => l.includes(t));
    expect(desenhado("Segunda-feira, 23/11")).toBe(true);
    for (let i = 1; i <= 8; i++) expect(desenhado(`Meta longa ${i}`), `Meta longa ${i}`).toBe(true);
    expect(doc._pdfMakePages.length).toBeGreaterThan(1);
  }, 60_000);

  it("uma meta cuja linha é mais alta que a página (observação e plano no limite de 2.000 caracteres) não some", async () => {
    // Com a linha inteira obrigatória (dontBreakRows), o pdfmake descartava a linha.
    const limite = "Observação no limite do campo, escrita com bastante detalhe sobre a situação. ".repeat(26).slice(0, 2000);
    const m = meta({
      id: "x1", dia: "2026-11-23", descricao: "Meta com texto no limite", status: "parcial", motivo: "tempo",
      observacao: limite, planoAcao: limite, encaminhamento: "aguardando",
    });
    const rel = montarRelatorioSemana({
      ...entrada_,
      escopo: "pessoa",
      pessoas: [{ email: ANA, nome: "Ana Souza" }],
      dados: { ...entrada_.dados, metas: [m], semanas: [], alteracoes: [] },
      entradas: [],
    });
    const doc = imprimir(definicaoRelatorioPdf(rel, LOGO));
    await paraBuffer(doc);
    expect(linhasDesenhadas(doc).some((l) => l.includes("Meta com texto no limite"))).toBe(true);
  }, 60_000);

  it("símbolos que a fonte não tem viram equivalentes que ela tem", () => {
    expect(limparTexto("Visita ✓ feita 👍 → próxima etapa ⚠️")).toBe("Visita (ok) feita -> próxima etapa (!)");
    const rel = montarRelatorioSemana({ ...entrada_, escopo: "pessoa", pessoas: [{ email: ANA, nome: "Ana ✓ Souza" }] });
    expect(JSON.stringify(definicaoRelatorioPdf(rel, LOGO))).not.toMatch(/[✓→👍]/u);
  });

  it("sem logo, o cabeçalho sai com o nome da empresa", () => {
    const d = definicaoRelatorioPdf(r, "") as { header: () => unknown };
    expect(JSON.stringify(d.header())).toContain("GTA ENERGIA");
  });

  it.skipIf(!process.env.GERAR_RELATORIO)("grava o PDF para conferência visual", async () => {
    const pasta = path.join(process.cwd(), "data", "_relatorio-teste");
    fs.mkdirSync(pasta, { recursive: true });
    for (const [nome, rel] of [
      ["equipe.pdf", r],
      ["pessoa.pdf", montarRelatorioSemana({ ...entrada_, escopo: "pessoa", pessoas: [{ email: ANA, nome: "Ana Souza" }] })],
    ] as const) {
      const arquivo = path.join(pasta, nome);
      fs.writeFileSync(arquivo, await paraBuffer(imprimir(definicaoRelatorioPdf(rel, LOGO))));
      expect(fs.statSync(arquivo).size).toBeGreaterThan(10_000);
    }
  }, 60_000);
});
