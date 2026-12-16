import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CartaoParaConfirmar, ErroDeConsulta, FERRAMENTAS, acharFerramenta, type Quem } from "@/lib/assistente/ferramentas";

/**
 * As consultas do assistente sobre os stores de verdade (num diretório
 * temporário): o que cada filtro traz e, principalmente, que ninguém vê pelo
 * assistente o que não vê na tela.
 */

const PAULO: Quem = { email: "paulo@gta.com", nome: "Paulo Souza", admin: false, podeVerEquipe: false, verFinanceiro: false };
const TIAGO: Quem = { email: "tiago@gta.com", nome: "Tiago Mendes", admin: false, podeVerEquipe: false, verFinanceiro: false };
const RENATA: Quem = { email: "renata@gta.com", nome: "Renata Souza Lima", admin: false, podeVerEquipe: true, verFinanceiro: false };
/** Administradora: todas as permissões. */
const CARLA: Quem = { email: "carla@gta.com", nome: "Carla Prado", admin: true, podeVerEquipe: true, verFinanceiro: true };
/** Quinta-feira, 08/10/2026, 12:00 em São Paulo. */
const AGORA = new Date("2026-10-08T15:00:00.000Z");

let cwdOriginal: string;
let tmp: string;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const consultar = (nome: string, entrada: Record<string, unknown>, quem: Quem = PAULO): Promise<any> => {
  const f = acharFerramenta(nome)!;
  return f.executar(f.esquema.parse(entrada) as never, quem, AGORA);
};
const titulos = (r: { tarefas: { titulo: string }[] }) => r.tarefas.map((t) => t.titulo);

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assistente-ferramentas-"));
  process.chdir(tmp);

  const { users } = await import("@/lib/users/store");
  const u = await users();
  for (const p of [PAULO, TIAGO, RENATA, CARLA]) {
    await u.create({ email: p.email, name: p.nome, passwordHash: "x", role: p.admin ? "admin" : "member", comercial: p === TIAGO, mustChangePassword: false, active: true });
  }
  await u.create({ email: "saiu@gta.com", name: "Paulo Antigo", passwordHash: "x", role: "member", comercial: false, mustChangePassword: false, active: false });

  const { getTaskStore } = await import("@/lib/tasks/store");
  const tarefa = (titulo: string, extra: Record<string, unknown>) =>
    getTaskStore().create({
      titulo, descricao: "", cliente: "", categoria: "Projetos", tipoDemanda: "", demandante: "operacional", responsavel: PAULO.email,
      status: "andamento", prioridade: "media", prazo: "", prazoComercial: "", prazoOperacional: "", horaComercial: "", horaOperacional: "",
      estimativaMin: 0, negociacaoId: "", serviceKey: "", criadoPor: PAULO.email, ...extra,
    } as Parameters<ReturnType<typeof getTaskStore>["create"]>[0]);
  await tarefa("Memorial da subestação", { cliente: "Escola Horizonte", prazoOperacional: "2026-10-01", prioridade: "alta" });
  await tarefa("Vistoria no galpão", { responsavel: TIAGO.email, prazoOperacional: "2026-10-20" });
  // Vence hoje: de manhã já passou; à tarde ainda não.
  await tarefa("Enviar o orçamento", { prazoComercial: "2026-10-08", horaComercial: "09:00" });
  await tarefa("Revisar a planilha", { responsavel: TIAGO.email, prazoOperacional: "2026-10-08", horaOperacional: "18:00" });
  // Entregue com o prazo vencido: o relógio parou na entrega.
  await tarefa("Laudo entregue", { status: "entregue", prazoOperacional: "2026-09-01" });
  await tarefa("Projeto verificado", { status: "concluida", prazoOperacional: "2026-09-01" });
  const solar = await tarefa("Orçamento solar", { cliente: "Residencial Ipê", prazo: "2026-10-30", descricao: "Usina de 10 kWp no telhado.", estimativaMin: 150 });
  await getTaskStore().addComment(solar.id, { autor: "Tiago Mendes", texto: "O cliente mandou a conta de luz." });

  const { getExpedienteStore } = await import("@/lib/expediente/store");
  const exp = getExpedienteStore();
  const meta = (usuarioEmail: string, dia: string, descricao: string, extra: Record<string, unknown> = {}) =>
    exp.createMeta({
      usuarioEmail, dia, diaFim: "", ordem: 0, descricao, tarefaId: "", status: "pendente", observacao: "", motivo: "", planoAcao: "",
      encaminhamento: "", reprogramadaPara: "", origemId: "", reprogramadaDe: "", reprogramacoes: 0, ...extra,
    } as Parameters<typeof exp.createMeta>[0]);
  const m1 = await meta(PAULO.email, "2026-10-06", "Levantar as cargas", { tarefaId: solar.id, status: "completo" });
  const m2 = await meta(TIAGO.email, "2026-10-07", "Visita técnica", { status: "parcial", observacao: "Faltou medir o quadro." });
  await meta(PAULO.email, "2026-09-29", "Meta da semana anterior");
  // Agosto de Tiago: 16 metas, uma por dia útil a partir de 03/08, alternando o resultado.
  for (let i = 0; i < 16; i++) {
    await meta(TIAGO.email, `2026-08-${String(3 + i).padStart(2, "0")}`, `Meta de agosto ${i + 1}`, { status: i % 2 ? "parcial" : "completo" });
  }
  await exp.salvarDia({
    usuarioEmail: PAULO.email, dia: "2026-10-06", encerradoEm: "2026-10-06T21:00:00.000Z", encerramentos: 1, justificativaHorario: "",
    minutosApontados: 90, minutosJornada: 0,
  });

  const { getTrackerStore } = await import("@/lib/tracker/store");
  const lancar = (usuarioEmail: string, inicio: string, fim: string, extra: Record<string, unknown> = {}) =>
    getTrackerStore().create({ usuarioEmail, descricao: "", cliente: "", categoria: "", tags: [], inicio, fim, ...extra });
  await lancar(PAULO.email, "2026-10-06T12:00:00.000Z", "2026-10-06T13:30:00.000Z", { metaId: m1.id, tarefaId: solar.id, cliente: "Residencial Ipê" });
  await lancar(PAULO.email, "2026-10-07T12:00:00.000Z", "2026-10-07T12:40:00.000Z", { descricao: "Reunião" });
  await lancar(TIAGO.email, "2026-10-07T13:00:00.000Z", "2026-10-07T15:00:00.000Z", { metaId: m2.id });
  await lancar(PAULO.email, "2026-09-29T12:00:00.000Z", "2026-09-29T20:00:00.000Z");

  const { getFunilStore, funilPadrao } = await import("@/lib/crm/funis-store");
  const funil = await getFunilStore().create(funilPadrao());
  const { getNegociacaoStore } = await import("@/lib/crm/negociacoes-store");
  const negociacao = (nome: string, valor: number, extra: Record<string, unknown> = {}) =>
    getNegociacaoStore().create({
      nome, funilId: funil.id, etapaId: funil.etapas[1].id, valor, empresaId: "", empresaNome: "Padaria Modelo", contatoIds: [], responsavel: PAULO.email,
      responsavelNome: PAULO.nome, fonteId: "", fonteNome: "", situacao: "aberta", motivoPerdaId: "", motivoPerdaNome: "", previsao: "2026-11-15",
      qualificacao: 0, produtos: [], campos: {}, anotacoes: [], fechadoEm: "", fechadoPor: "", criadoPor: PAULO.email, ...extra,
    } as Parameters<ReturnType<typeof getNegociacaoStore>["create"]>[0]);
  await negociacao("Usina solar da padaria", 80000);
  await negociacao("SPDA do galpão", 12500.5, { empresaNome: "Galpão Norte", responsavel: TIAGO.email, responsavelNome: TIAGO.nome });
  await negociacao("Laudo antigo", 3000, { situacao: "ganha" });

  const negociacoes = await getNegociacaoStore().list();
  const padaria = negociacoes.find((n) => n.nome === "Usina solar da padaria")!;
  const { getTarefaCrmStore } = await import("@/lib/crm/tarefas-store");
  const compromisso = (assunto: string, extra: Record<string, unknown>) =>
    getTarefaCrmStore().create({
      negociacaoId: "", negociacaoNome: "", clienteId: "", clienteNome: "", tipo: "ligacao", assunto, data: "2026-10-08", hora: "", notas: "",
      responsavel: PAULO.email, responsavelNome: PAULO.nome, repetirCada: 0, repetirUnidade: "", concluida: false, concluidaEm: "", concluidaPor: "",
      concluidaPorNome: "", comentario: "", proximaId: "", criadoPor: PAULO.email, ...extra,
    } as Parameters<ReturnType<typeof getTarefaCrmStore>["create"]>[0]);
  await compromisso("Ligar para confirmar a visita", { negociacaoId: padaria.id, negociacaoNome: padaria.nome, hora: "09:00" });
  await compromisso("Mandar a proposta revisada", { tipo: "email", hora: "16:00", clienteNome: "Galpão Norte", responsavel: TIAGO.email, responsavelNome: TIAGO.nome });
  await compromisso("Visita na obra", { tipo: "visita", data: "2026-10-05", clienteNome: "Galpão Norte" });
  await compromisso("Follow-up trimestral", { data: "2026-09-10", concluida: true, concluidaEm: "2026-09-10T18:00:00.000Z", concluidaPorNome: PAULO.nome, comentario: "Cliente satisfeito.", repetirCada: 3, repetirUnidade: "meses" });

  const { getContatoStore } = await import("@/lib/crm/contatos-store");
  await getContatoStore().create({
    nome: "Sérgio Almeida", cargo: "Proprietário", email: "sergio@padaria.exemplo", telefone: "(62) 99999-0000", empresaId: "cli-1", empresaNome: "Padaria Modelo",
    observacoes: "Prefere WhatsApp.", criadoPor: PAULO.email,
  });

  const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
  const orcamento = (cliente: string, extra: Record<string, unknown>) =>
    getOrcamentoStore().create({
      cliente, fonte: "interno", estacao: "em_revisao", serviceKey: "spda", descricao: "", criadoPor: PAULO.email, criadoPorNome: PAULO.nome, ...extra,
    } as Parameters<ReturnType<typeof getOrcamentoStore>["create"]>[0]);
  await orcamento("Galpão Norte", { valor: 12500.5 });
  await orcamento("Condomínio Aurora", {
    fonte: "externo", serviceKey: "", valor: 40000,
    ficha: { custoBase: 20000, fator: 1.6, faturamento: 40000, impostosPct: 0.12, margemLiquida: 0.215 },
  });
  await orcamento("Escola Horizonte", { estacao: "aprovado", valor: 9000, parecer: "Aprovado com prazo de 30 dias.", decididoPor: CARLA.email, decididoEm: "2026-10-02T14:00:00.000Z" });

  const { getFornecedorStore } = await import("@/lib/fornecedores/store");
  await getFornecedorStore().create({
    nome: "Elétrica Central", razaoSocial: "", documento: "", cidade: "Goiânia", uf: "GO", site: "", categorias: ["Cabos e condutores", "Disjuntores"],
    contatos: [{ nome: "Marina", funcao: "Vendas", telefone: "(62) 3000-0000", email: "vendas@exemplo.com" }],
    condicoes: "", cotacao: "Pedir por e-mail, com a lista de materiais.", observacoes: "", criadoPor: PAULO.email,
  } as Parameters<ReturnType<typeof getFornecedorStore>["create"]>[0]);

  const { getClienteStore } = await import("@/lib/clientes/store");
  await getClienteStore().create({
    nome: "Padaria Modelo", tipoPessoa: "PJ", documento: "", contatoNome: "Sérgio", telefone: "(62) 99999-0000", email: "", cep: "", logradouro: "",
    numero: "", bairro: "", cidade: "Anápolis", uf: "GO", segmento: "Comércio", observacoes: "", criadoPor: PAULO.email,
  } as Parameters<ReturnType<typeof getClienteStore>["create"]>[0]);
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("consultar_tarefas", () => {
  it("por padrão traz as abertas de todos, atrasadas primeiro e depois pelo prazo", async () => {
    const r = await consultar("consultar_tarefas", {});
    expect(r).toMatchObject({ total: 5, exibindo: 5, filtro: { situacao: "abertas", responsavel: "todos" } });
    expect(titulos(r)).toEqual(["Memorial da subestação", "Enviar o orçamento", "Revisar a planilha", "Vistoria no galpão", "Orçamento solar"]);
    expect(r.tarefas[0]).toMatchObject({ cliente: "Escola Horizonte", responsavel: "Paulo Souza", status: "Em Andamento", prioridade: "Alta", prazo_operacional: "01/10", atrasada: true });
    // O prazo legado vale como operacional; e-mail de colega não sai.
    expect(r.tarefas[4]).toMatchObject({ prazo_operacional: "30/10" });
    expect(JSON.stringify(r)).not.toContain("@gta.com");
  });

  it("atrasada é prazo vencido e ainda não entregue — com a hora, quando há", async () => {
    expect(titulos(await consultar("consultar_tarefas", { situacao: "atrasadas" }))).toEqual(["Memorial da subestação", "Enviar o orçamento"]);
    expect(titulos(await consultar("consultar_tarefas", { situacao: "concluidas" })).sort()).toEqual(["Laudo entregue", "Projeto verificado"]);
    expect((await consultar("consultar_tarefas", { situacao: "todas" })).total).toBe(7);
  });

  it("\"eu\" é quem pergunta; o nome acha a pessoa; nome ambíguo ou inexistente vira recusa com a lista", async () => {
    expect((await consultar("consultar_tarefas", { responsavel: "eu" }, TIAGO)).total).toBe(2);
    expect((await consultar("consultar_tarefas", { responsavel: "minhas" }, PAULO)).filtro.responsavel).toBe("Paulo Souza");
    expect((await consultar("consultar_tarefas", { responsavel: "tiago" })).filtro.responsavel).toBe("Tiago Mendes");
    // "Souza" serve a Paulo e a Renata; o usuário inativo não entra na lista.
    await expect(consultar("consultar_tarefas", { responsavel: "Souza" })).rejects.toThrow(/Mais de uma pessoa.*Paulo Souza, Renata Souza Lima\./);
    const erro = await consultar("consultar_tarefas", { responsavel: "Zeca" }).catch((e) => e);
    expect(erro).toBeInstanceOf(ErroDeConsulta);
    expect(erro.message).not.toContain("Paulo Antigo");
  });

  it("a busca ignora acento e caixa, e o limite corta a lista sem esconder o total", async () => {
    expect(titulos(await consultar("consultar_tarefas", { busca: "SUBESTACAO" }))).toEqual(["Memorial da subestação"]);
    expect(titulos(await consultar("consultar_tarefas", { busca: "ipe" }))).toEqual(["Orçamento solar"]);
    expect(await consultar("consultar_tarefas", { limite: 2 })).toMatchObject({ total: 5, exibindo: 2 });
  });
});

describe("consultar_expediente", () => {
  it("as próprias metas e horas, na semana corrente por padrão", async () => {
    const r = await consultar("consultar_expediente", {});
    expect(r).toMatchObject({ periodo: "05/10 a 11/10", hoje: "08/10", de_quem: "Paulo Souza" });
    expect(r.pessoas).toHaveLength(1);
    const [eu] = r.pessoas;
    expect(eu).toMatchObject({ pessoa: "Paulo Souza", total_de_horas: "2h 10min", horas_fora_de_metas: "40min" });
    expect(eu.metas).toEqual([{ descricao: "Levantar as cargas", quando: "06/10", resultado: "Completo", tarefa: "Orçamento solar", horas_apontadas: "1h 30min" }]);
    expect(eu.dias).toEqual([
      { dia: "ter 06/10", horas: "1h 30min", expediente_encerrado: true },
      { dia: "qua 07/10", horas: "40min", expediente_encerrado: false },
    ]);
    expect(eu.horas_por_cliente).toEqual([{ nome: "Residencial Ipê", horas: "1h 30min" }, { nome: "Sem cliente", horas: "40min" }]);
  });

  it("as metas e horas de outra pessoa só saem para quem acompanha a equipe", async () => {
    for (const pessoa of ["Tiago", "todos", "equipe"]) {
      await expect(consultar("consultar_expediente", { pessoa }, PAULO)).rejects.toThrow(/^Sem permissão/);
    }
    // Pedir a si mesmo pelo nome não é pedir outra pessoa.
    expect((await consultar("consultar_expediente", { pessoa: "Paulo Souza" }, PAULO)).pessoas).toHaveLength(1);

    const deTiago = await consultar("consultar_expediente", { pessoa: "Tiago" }, RENATA);
    expect(deTiago.pessoas).toMatchObject([{ pessoa: "Tiago Mendes", total_de_horas: "2h" }]);
    expect(deTiago.pessoas[0].metas[0]).toMatchObject({ resultado: "Parcial", observacao: "Faltou medir o quadro." });

    const equipe = await consultar("consultar_expediente", { pessoa: "todos" }, RENATA);
    expect(equipe.de_quem).toBe("toda a equipe");
    expect(equipe.pessoas.map((p: { pessoa: string }) => p.pessoa)).toEqual(["Paulo Souza", "Tiago Mendes"]);
  });

  it("o período pedido vale; invertido ou longo demais é recusado; vazio diz que não há nada", async () => {
    const anterior = await consultar("consultar_expediente", { desde: "2026-09-28", ate: "2026-10-04" });
    expect(anterior.pessoas[0]).toMatchObject({ total_de_horas: "8h" });
    expect(anterior.pessoas[0].metas).toHaveLength(1);
    await expect(consultar("consultar_expediente", { desde: "2026-10-08", ate: "2026-10-01" })).rejects.toThrow(ErroDeConsulta);
    // Sem o antigo teto de 31 dias: só um pedido acima de três anos é recusado.
    expect(await consultar("consultar_expediente", { desde: "2026-01-01", ate: "2026-03-01" })).toMatchObject({ pessoas: [] });
    await expect(consultar("consultar_expediente", { desde: "2020-01-01", ate: "2026-03-01" })).rejects.toThrow(/três anos/);
    expect(await consultar("consultar_expediente", { desde: "2026-01-05", ate: "2026-01-11" })).toMatchObject({ pessoas: [], observacao: "Nenhuma meta nem hora registrada no período." });
    // Data que não existe não passa da conferência da entrada.
    expect(acharFerramenta("consultar_expediente")!.esquema.safeParse({ desde: "2026-02-30" }).success).toBe(false);
  });
});

describe("consultar_expediente — período longo", () => {
  it("até três meses as horas vêm por semana; acima disso, por mês — com o total do período inteiro", async () => {
    const [doBimestre] = (await consultar("consultar_expediente", { desde: "2026-09-01", ate: "2026-10-31" })).pessoas;
    expect(doBimestre.total_de_horas).toBe("10h 10min");
    expect(doBimestre).not.toHaveProperty("dias");
    expect(doBimestre.por_semana).toEqual([
      { periodo: "28/09 a 04/10", horas: "8h", dias_com_registro: 1, expedientes_encerrados: 0 },
      { periodo: "05/10 a 11/10", horas: "2h 10min", dias_com_registro: 2, expedientes_encerrados: 1 },
    ]);
    expect(doBimestre.metas.map((m: { descricao: string }) => m.descricao)).toEqual(["Meta da semana anterior", "Levantar as cargas"]);

    const [doAno] = (await consultar("consultar_expediente", { desde: "2026-01-01", ate: "2026-12-31" })).pessoas;
    expect(doAno.total_de_horas).toBe("10h 10min");
    expect(doAno.por_mes).toEqual([
      { periodo: "set/2026", horas: "8h", dias_com_registro: 1, expedientes_encerrados: 0 },
      { periodo: "out/2026", horas: "2h 10min", dias_com_registro: 2, expedientes_encerrados: 1 },
    ]);
  });

  it("muitas metas: lista as mais recentes e conta todas por resultado; a regra de permissão não muda", async () => {
    const naEquipe = await consultar("consultar_expediente", { pessoa: "todos", desde: "2026-08-01", ate: "2026-08-31" }, RENATA);
    const [tiago] = naEquipe.pessoas;
    expect(tiago.pessoa).toBe("Tiago Mendes");
    expect(tiago.metas).toHaveLength(15);
    expect(tiago.metas[0].descricao).toBe("Meta de agosto 2");
    expect(tiago.metas[14].descricao).toBe("Meta de agosto 16");
    expect(tiago).toMatchObject({ metas_no_periodo: 16, metas_por_resultado: { Completo: 8, Parcial: 8 } });

    // De uma pessoa só, o teto é maior: as 16 vêm todas, sem a contagem à parte.
    const [so] = (await consultar("consultar_expediente", { pessoa: "Tiago", desde: "2026-08-01", ate: "2026-08-31" }, RENATA)).pessoas;
    expect(so.metas).toHaveLength(16);
    expect(so).not.toHaveProperty("metas_no_periodo");

    await expect(consultar("consultar_expediente", { pessoa: "Tiago", desde: "2026-01-01", ate: "2026-12-31" }, PAULO)).rejects.toThrow(/^Sem permissão/);
  });
});

describe("consultar_tarefa", () => {
  it("pelo link ou pelo título: descrição, comentários, estimativa e as metas com as horas", async () => {
    const lista = await consultar("consultar_tarefas", { busca: "orcamento solar" });
    const pelaLista = await consultar("consultar_tarefa", { tarefa: lista.tarefas[0].link });
    const peloTitulo = await consultar("consultar_tarefa", { tarefa: "orçamento SOLAR" });
    expect(peloTitulo).toEqual(pelaLista);
    expect(peloTitulo).toMatchObject({
      titulo: "Orçamento solar",
      descricao: "Usina de 10 kWp no telhado.",
      estimativa: "2h 30min",
      prazo_operacional: "30/10",
      responsavel: "Paulo Souza",
      criada_por: "Paulo Souza",
      comentarios: [{ autor: "Tiago Mendes", texto: "O cliente mandou a conta de luz." }],
      metas_do_expediente: [{ pessoa: "Paulo Souza", quando: "06/10", descricao: "Levantar as cargas", resultado: "Completo", horas: "1h 30min" }],
      horas_apontadas_nas_metas: "1h 30min",
    });
    expect(JSON.stringify(peloTitulo)).not.toContain("@gta.com");
  });

  it("as metas de outra pessoa seguem a regra do Expediente: quem não acompanha a equipe só sabe que existem", async () => {
    const r = await consultar("consultar_tarefa", { tarefa: "Orçamento solar" }, TIAGO);
    expect(r.metas_do_expediente).toEqual([]);
    expect(r.metas_de_outras_pessoas_sem_acesso).toBe(1);
    expect((await consultar("consultar_tarefa", { tarefa: "Orçamento solar" }, RENATA)).metas_do_expediente).toHaveLength(1);
  });

  it("título que bate com várias pede escolha, com os links; nenhum diz que não achou", async () => {
    await expect(consultar("consultar_tarefa", { tarefa: "orçamento" })).rejects.toThrow(/Mais de uma tarefa.*"Enviar o orçamento".*\/tarefas\//);
    await expect(consultar("consultar_tarefa", { tarefa: "inexistente" })).rejects.toThrow(/Nenhuma tarefa/);
  });
});

describe("CRM: tarefas e contatos", () => {
  it("tarefas do CRM: abertas pela data, atrasadas pela hora, as de hoje e as concluídas com o que aconteceu", async () => {
    const abertas = await consultar("consultar_tarefas_do_crm", {});
    expect(abertas.tarefas.map((t: { assunto: string }) => t.assunto)).toEqual(["Visita na obra", "Ligar para confirmar a visita", "Mandar a proposta revisada"]);
    expect(abertas.tarefas[1]).toMatchObject({ tipo: "Ligação", cliente: "Padaria Modelo", negociacao: "Usina solar da padaria", quando: "qui 08/10, 09:00", atrasada: true });
    expect(abertas.tarefas[1].link).toMatch(/^\/crm\/negociacoes\//);

    // Meio-dia: a ligação das 9h já passou; o e-mail das 16h, ainda não.
    expect((await consultar("consultar_tarefas_do_crm", { situacao: "atrasadas" })).tarefas.map((t: { assunto: string }) => t.assunto)).toEqual(["Visita na obra", "Ligar para confirmar a visita"]);
    expect((await consultar("consultar_tarefas_do_crm", { situacao: "hoje", responsavel: "eu" }, TIAGO)).tarefas).toMatchObject([{ assunto: "Mandar a proposta revisada", tipo: "E-mail" }]);
    expect((await consultar("consultar_tarefas_do_crm", { situacao: "concluidas" })).tarefas).toMatchObject([
      { assunto: "Follow-up trimestral", repete: "a cada 3 meses", concluida: { em: "10/09", por: "Paulo Souza", o_que_aconteceu: "Cliente satisfeito." } },
    ]);
    expect((await consultar("consultar_tarefas_do_crm", { busca: "galpao" })).total).toBe(2);
  });

  it("contatos pelo nome, pela empresa ou pelo telefone", async () => {
    const r = await consultar("consultar_contatos", { busca: "padaria" });
    expect(r.contatos).toEqual([
      { nome: "Sérgio Almeida", cargo: "Proprietário", empresa: "Padaria Modelo", telefone: "(62) 99999-0000", email: "sergio@padaria.exemplo", observacoes: "Prefere WhatsApp.", link: "/crm/clientes/cli-1" },
    ]);
    expect((await consultar("consultar_contatos", { busca: "99999" })).total).toBe(1);
    expect((await consultar("consultar_contatos", { busca: "Sergio" })).total).toBe(1);
  });
});

describe("consultar_aprovacoes", () => {
  it("em revisão por padrão; custo, fator e margem só para quem tem acesso ao financeiro dos orçamentos", async () => {
    const paulo = await consultar("consultar_aprovacoes", {});
    expect(paulo.total).toBe(2);
    const externo = paulo.orcamentos.find((o: { cliente: string }) => o.cliente === "Condomínio Aurora");
    expect(externo).toMatchObject({ servico: "Orçamento externo", situacao: "Em revisão", valor: "R$ 40.000,00", enviado_por: "Paulo Souza" });
    expect(externo.ficha_financeira).toBeUndefined();
    expect(JSON.stringify(paulo)).not.toMatch(/20\.000|margem/i);

    const carla = (await consultar("consultar_aprovacoes", { busca: "aurora" }, CARLA)).orcamentos[0];
    expect(carla.ficha_financeira).toEqual({ custo_base: "R$ 20.000,00", fator: "1,6", faturamento: "R$ 40.000,00", impostos: "12%", margem_liquida: "21,5%" });

    const aprovados = await consultar("consultar_aprovacoes", { situacao: "aprovados" });
    expect(aprovados.orcamentos).toMatchObject([{ cliente: "Escola Horizonte", situacao: "Aprovado", parecer: "Aprovado com prazo de 30 dias.", decidido: "02/10 por Carla Prado" }]);
    expect(aprovados.orcamentos[0].link).toMatch(/^\/aprovacoes\//);
  });
});

describe("consultar_equipe", () => {
  it("nome, perfil e time comercial para todos; e-mail e contas desativadas só para o administrador", async () => {
    const paulo = await consultar("consultar_equipe", {});
    // "Administrador" é a conta que o cadastro semeia na primeira carga.
    expect(paulo.pessoas.map((p: { nome: string }) => p.nome)).toEqual(["Administrador", "Carla Prado", "Paulo Souza", "Renata Souza Lima", "Tiago Mendes"]);
    const de = (r: { pessoas: { nome: string }[] }, nome: string) => r.pessoas.find((p) => p.nome === nome);
    expect(de(paulo, "Carla Prado")).toEqual({ nome: "Carla Prado", perfil: "Administrador" });
    expect(de(paulo, "Tiago Mendes")).toMatchObject({ perfil: "Membro", comercial: true });
    expect(JSON.stringify(paulo)).not.toMatch(/@gta\.com|Paulo Antigo/);

    const carla = await consultar("consultar_equipe", {}, CARLA);
    expect(de(carla, "Paulo Souza")).toMatchObject({ nome: "Paulo Souza", email: "paulo@gta.com" });
    expect(carla.contas_desativadas).toEqual(["Paulo Antigo"]);
  });
});

describe("criar_tarefa", () => {
  const preparar = (entrada: Record<string, unknown>, quem: Quem = PAULO) => consultar("criar_tarefa", entrada, quem);

  it("devolve o cartão para a pessoa confirmar e NÃO grava a tarefa", async () => {
    const { getTaskStore } = await import("@/lib/tasks/store");
    const antes = (await getTaskStore().list()).length;
    const r = await preparar({ titulo: "Revisar o memorial", responsavel: "Tiago", prazo: "2026-10-09", hora: "17:00", prioridade: "alta", estimativa_horas: 2.5, cliente: "Escola Horizonte" });
    expect(r).toBeInstanceOf(CartaoParaConfirmar);
    expect(r.cartao).toMatchObject({ tipo: "tarefa", titulo: "Revisar o memorial" });
    expect(r.cartao.dados).toMatchObject({
      titulo: "Revisar o memorial", responsavel: TIAGO.email, prioridade: "alta", prazoOperacional: "2026-10-09", horaOperacional: "17:00",
      estimativaMin: 150, cliente: "Escola Horizonte", status: "afazer", demandante: "operacional",
    });
    expect(r.cartao.linhas).toEqual([
      { rotulo: "Responsável", valor: "Tiago Mendes" },
      { rotulo: "Cliente", valor: "Escola Horizonte" },
      { rotulo: "Prioridade", valor: "Alta" },
      { rotulo: "Prazo", valor: "sex 09/10, 17:00" },
      { rotulo: "Estimativa", valor: "2h 30min" },
    ]);
    expect(r.paraOModelo).toMatch(/AINDA NÃO EXISTE/);
    expect((await getTaskStore().list()).length).toBe(antes);
  });

  it("sem responsável, é quem pede; sem prazo, diz que não tem", async () => {
    const r = await preparar({ titulo: "Organizar os arquivos" }, TIAGO);
    expect(r.cartao.dados.responsavel).toBe(TIAGO.email);
    expect(r.cartao.linhas).toContainEqual({ rotulo: "Responsável", valor: "Tiago Mendes (você)" });
    expect(r.cartao.linhas).toContainEqual({ rotulo: "Prazo", valor: "Sem prazo" });
  });

  it("recusa prazo vencido, hora sem data, \"todos\" e quem saiu da equipe", async () => {
    await expect(preparar({ titulo: "X", prazo: "2026-10-07" })).rejects.toThrow(/já passou/);
    await expect(preparar({ titulo: "X", hora: "10:00" })).rejects.toThrow(/precisa da data/);
    await expect(preparar({ titulo: "X", responsavel: "todos" })).rejects.toThrow(/um responsável só/);
    await expect(preparar({ titulo: "X", responsavel: "Paulo Antigo" })).rejects.toThrow(/Não há ninguém/);
    expect(acharFerramenta("criar_tarefa")!.esquema.safeParse({ titulo: "X", prioridade: "urgente" }).success).toBe(false);
    expect(acharFerramenta("criar_tarefa")!.esquema.safeParse({ titulo: "X", hora: "25:00", prazo: "2026-10-09" }).success).toBe(false);
  });
});

describe("demais consultas", () => {
  it("negociações: abertas por padrão, da maior para a menor, com a soma e a etapa pelo nome", async () => {
    const r = await consultar("consultar_negociacoes", {});
    expect(r).toMatchObject({ total: 2, soma_dos_valores: "R$ 92.500,50" });
    expect(r.negociacoes[0]).toMatchObject({ nome: "Usina solar da padaria", cliente: "Padaria Modelo", valor: "R$ 80.000,00", situacao: "Em aberto", previsao_de_fechamento: "15/11" });
    expect(typeof r.negociacoes[0].etapa).toBe("string");
    expect(r.negociacoes[0].link).toMatch(/^\/crm\/negociacoes\//);
    expect((await consultar("consultar_negociacoes", { situacao: "ganhas" })).total).toBe(1);
    expect((await consultar("consultar_negociacoes", { responsavel: "eu" }, TIAGO)).soma_dos_valores).toBe("R$ 12.500,50");
    expect((await consultar("consultar_negociacoes", { busca: "galpao" })).total).toBe(1);
  });

  it("clientes, fornecedores, preços e propostas", async () => {
    expect((await consultar("consultar_clientes", { busca: "padaria" })).clientes).toMatchObject([
      { nome: "Padaria Modelo", contato: "Sérgio", telefone: "(62) 99999-0000", cidade: "Anápolis/GO", segmento: "Comércio" },
    ]);
    expect((await consultar("consultar_clientes", { busca: "anapolis" })).total).toBe(1);

    const cabos = await consultar("consultar_fornecedores", { busca: "cabos" });
    expect(cabos.fornecedores).toMatchObject([
      { nome: "Elétrica Central", cidade: "Goiânia/GO", fornece: ["Cabos e condutores", "Disjuntores"], como_cotar: "Pedir por e-mail, com a lista de materiais." },
    ]);
    expect(cabos.fornecedores[0].contatos[0]).toMatchObject({ nome: "Marina", telefone: "(62) 3000-0000" });
    expect((await consultar("consultar_fornecedores", { busca: "transformador" })).total).toBe(0);
    expect((await consultar("consultar_fornecedores", {})).total).toBe(1);

    const precos = await consultar("consultar_precos_de_materiais", { busca: "cabo", limite: 3 });
    expect(precos.total).toBeGreaterThan(0);
    expect(precos.materiais[0].preco).toMatch(/^R\$ \d/);
    expect(precos.materiais[0]).toHaveProperty("unidade");

    expect(await consultar("consultar_propostas", {})).toMatchObject({ total: 0, propostas: [] });
  });

  it("as ferramentas consultam — as únicas ações são criar_tarefa, criar_contato e criar_fornecedor —, têm nome único e uma entrada que recusa o que não conhece", () => {
    const nomes = FERRAMENTAS.map((f) => f.definicao.name);
    expect(new Set(nomes).size).toBe(nomes.length);
    expect(nomes.filter((n) => !n.startsWith("consultar_"))).toEqual(["criar_tarefa", "criar_contato", "criar_fornecedor"]);
    for (const f of FERRAMENTAS) {
      expect(f.definicao.input_schema.type).toBe("object");
      // Quem aceita `limite` recusa um número fora do teto, em vez de devolver a base inteira.
      const propriedades = (f.definicao.input_schema.properties ?? {}) as Record<string, unknown>;
      if ("limite" in propriedades) {
        expect(f.esquema.safeParse({ busca: "x", limite: 50 }).success).toBe(true);
        expect(f.esquema.safeParse({ busca: "x", limite: 5000 }).success).toBe(false);
      }
    }
    expect(FERRAMENTAS.filter((f) => "limite" in ((f.definicao.input_schema.properties ?? {}) as object))).toHaveLength(9);
    // Não existe ferramenta para o Financeiro nem para o custo por hora das pessoas.
    expect(nomes.join(" ")).not.toMatch(/financeiro|caixa|dre|custo/i);
  });
});

// Por último: cria clientes e contatos que as consultas acima não esperam.
describe("criar_contato", () => {
  const preparar = (entrada: Record<string, unknown>) => consultar("criar_contato", entrada);

  it("devolve o cartão para a pessoa confirmar, ligado ao cliente do CRM, e NÃO grava o contato", async () => {
    const { getContatoStore } = await import("@/lib/crm/contatos-store");
    const { getClienteStore } = await import("@/lib/clientes/store");
    const padaria = (await getClienteStore().list()).find((c) => c.nome === "Padaria Modelo")!;
    const antes = (await getContatoStore().list()).length;

    const r = await preparar({ nome: "Joana Prado", cliente: "padaria modelo", cargo: "Gerente", telefone: "(62) 98888-1111", email: "joana@padaria.exemplo", observacoes: "Atende de manhã." });
    expect(r).toBeInstanceOf(CartaoParaConfirmar);
    expect(r.cartao).toMatchObject({ tipo: "contato", titulo: "Joana Prado" });
    expect(r.cartao.dados).toEqual({
      nome: "Joana Prado", cargo: "Gerente", email: "joana@padaria.exemplo", telefone: "(62) 98888-1111",
      empresaId: padaria.id, empresaNome: "Padaria Modelo", observacoes: "Atende de manhã.",
    });
    expect(r.cartao.linhas).toEqual([
      { rotulo: "Cliente", valor: "Padaria Modelo" },
      { rotulo: "Cargo", valor: "Gerente" },
      { rotulo: "Telefone", valor: "(62) 98888-1111" },
      { rotulo: "E-mail", valor: "joana@padaria.exemplo" },
      { rotulo: "Observações", valor: "Atende de manhã." },
    ]);
    expect(r.paraOModelo).toMatch(/AINDA NÃO EXISTE/);
    expect((await getContatoStore().list()).length).toBe(antes);
  });

  it("sem cliente, o cartão diz \"Sem cliente\"; o cliente que não está no CRM é recusado", async () => {
    const r = await preparar({ nome: "Marcos Teles", telefone: "62 3333-4444" });
    expect(r.cartao.dados).toMatchObject({ empresaId: "", empresaNome: "" });
    expect(r.cartao.linhas[0]).toEqual({ rotulo: "Cliente", valor: "Sem cliente" });
    await expect(preparar({ nome: "X", cliente: "Construtora Inexistente" })).rejects.toThrow(/Não há cliente cadastrado/);
  });

  it("recusa o contato que já existe (e-mail, telefone ou nome no mesmo cliente) e o e-mail inválido", async () => {
    const { getContatoStore } = await import("@/lib/crm/contatos-store");
    const { getClienteStore } = await import("@/lib/clientes/store");
    const padaria = (await getClienteStore().list()).find((c) => c.nome === "Padaria Modelo")!;
    await getContatoStore().create({
      nome: "Rita Campos", cargo: "", email: "rita@padaria.exemplo", telefone: "(62) 97777-2222", empresaId: padaria.id, empresaNome: padaria.nome,
      observacoes: "", criadoPor: PAULO.email,
    });
    await expect(preparar({ nome: "Rita C.", cliente: "Padaria Modelo", email: "RITA@padaria.exemplo" })).rejects.toThrow(/Já existe o contato "Rita Campos"/);
    await expect(preparar({ nome: "Outra", cliente: "Padaria Modelo", telefone: "62 97777-2222" })).rejects.toThrow(/Já existe/);
    await expect(preparar({ nome: "rita campos", cliente: "Padaria Modelo" })).rejects.toThrow(/Já existe/);
    // Em outro cliente (ou sem cliente), é outra pessoa.
    expect((await preparar({ nome: "Rita Campos" })).cartao.tipo).toBe("contato");
    await expect(preparar({ nome: "Y", email: "nao-e-email" })).rejects.toThrow(/não passaram na conferência/);
  });

  it("cliente ambíguo vira pergunta", async () => {
    const { getClienteStore } = await import("@/lib/clientes/store");
    await getClienteStore().create({
      nome: "Padaria Central", tipoPessoa: "PJ", documento: "", contatoNome: "", telefone: "", email: "", cep: "", logradouro: "",
      numero: "", bairro: "", cidade: "Goiânia", uf: "GO", segmento: "Comércio", observacoes: "", criadoPor: PAULO.email,
    } as Parameters<ReturnType<typeof getClienteStore>["create"]>[0]);
    await expect(preparar({ nome: "Z", cliente: "padaria" })).rejects.toThrow(/Mais de um cliente/);
    // O nome exato desfaz a ambiguidade.
    expect((await preparar({ nome: "Z", cliente: "Padaria Central" })).cartao.dados.empresaNome).toBe("Padaria Central");
  });
});

describe("criar_fornecedor", () => {
  const preparar = (entrada: Record<string, unknown>) => consultar("criar_fornecedor", entrada);

  it("devolve o cartão para a pessoa confirmar e NÃO grava o fornecedor", async () => {
    const { getFornecedorStore } = await import("@/lib/fornecedores/store");
    const antes = (await getFornecedorStore().list()).length;
    const r = await preparar({
      nome: "Solar Distribuidora", cidade: "Goiânia", uf: "go", site: "solardist.exemplo",
      categorias: ["Solar fotovoltaico", "Cabos e condutores"],
      contatos: [{ nome: "Lucas", funcao: "Vendedor", telefone: "(62) 99999-1234", email: "lucas@solardist.exemplo" }, { funcao: "Financeiro", email: "fin@solardist.exemplo" }],
      condicoes: "Frete grátis acima de R$ 5 mil.", cotacao: "Pedir pelo WhatsApp do Lucas.",
    });
    expect(r).toBeInstanceOf(CartaoParaConfirmar);
    expect(r.cartao).toMatchObject({ tipo: "fornecedor", titulo: "Solar Distribuidora" });
    // Categorias na ordem da lista do cadastro; UF em maiúsculas.
    expect(r.cartao.dados).toMatchObject({ uf: "GO", categorias: ["Cabos e condutores", "Solar fotovoltaico"] });
    expect(r.cartao.dados.contatos).toHaveLength(2);
    expect(r.cartao.linhas).toEqual([
      { rotulo: "Cidade", valor: "Goiânia/GO" },
      { rotulo: "Site", valor: "solardist.exemplo" },
      { rotulo: "Fornece", valor: "Cabos e condutores, Solar fotovoltaico" },
      { rotulo: "Contatos", valor: "Lucas (Vendedor) · (62) 99999-1234 · lucas@solardist.exemplo\nFinanceiro · fin@solardist.exemplo" },
      { rotulo: "Condições", valor: "Frete grátis acima de R$ 5 mil." },
      { rotulo: "Cotação", valor: "Pedir pelo WhatsApp do Lucas." },
    ]);
    expect(r.paraOModelo).toMatch(/AINDA NÃO EXISTE/);
    expect((await getFornecedorStore().list()).length).toBe(antes);
  });

  it("só o nome basta; recusa o que já existe (nome ou CNPJ), categoria fora da lista e e-mail inválido", async () => {
    const r = await preparar({ nome: "Casa do Eletricista" });
    expect(r.cartao.linhas).toEqual([{ rotulo: "Fornece", valor: "Sem categoria" }]);

    const { getFornecedorStore } = await import("@/lib/fornecedores/store");
    await getFornecedorStore().create({
      nome: "Cabos Brasil", razaoSocial: "", documento: "12.345.678/0001-90", cidade: "Anápolis", uf: "GO", site: "", categorias: [], contatos: [],
      condicoes: "", cotacao: "", observacoes: "", criadoPor: PAULO.email,
    } as Parameters<ReturnType<typeof getFornecedorStore>["create"]>[0]);
    await expect(preparar({ nome: "cabos brasil" })).rejects.toThrow(/Já existe o fornecedor "Cabos Brasil" \(Anápolis\/GO\)/);
    await expect(preparar({ nome: "CB Cabos", documento: "12345678000190" })).rejects.toThrow(/Já existe/);
    // O fornecedor que já existia antes (o da base de teste) também.
    await expect(preparar({ nome: "Elétrica Central" })).rejects.toThrow(/Já existe/);

    expect(acharFerramenta("criar_fornecedor")!.esquema.safeParse({ nome: "X", categorias: ["Bananas"] }).success).toBe(false);
    expect(acharFerramenta("criar_fornecedor")!.esquema.safeParse({ nome: "X", uf: "Goiás" }).success).toBe(false);
    await expect(preparar({ nome: "Y", contatos: [{ nome: "Z", email: "nao-e-email" }] })).rejects.toThrow(/não passaram na conferência/);
  });
});
