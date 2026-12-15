import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ErroDeConsulta, FERRAMENTAS, acharFerramenta, type Quem } from "@/lib/assistente/ferramentas";

/**
 * As consultas do assistente sobre os stores de verdade (num diretório
 * temporário): o que cada filtro traz e, principalmente, que ninguém vê pelo
 * assistente o que não vê na tela.
 */

const PAULO: Quem = { email: "paulo@gta.com", nome: "Paulo Souza", admin: false, podeVerEquipe: false };
const TIAGO: Quem = { email: "tiago@gta.com", nome: "Tiago Mendes", admin: false, podeVerEquipe: false };
const RENATA: Quem = { email: "renata@gta.com", nome: "Renata Souza Lima", admin: false, podeVerEquipe: true };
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
  for (const p of [PAULO, TIAGO, RENATA]) {
    await u.create({ email: p.email, name: p.nome, passwordHash: "x", role: "member", comercial: false, mustChangePassword: false, active: true });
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
  const solar = await tarefa("Orçamento solar", { cliente: "Residencial Ipê", prazo: "2026-10-30" });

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
    await expect(consultar("consultar_expediente", { desde: "2026-01-01", ate: "2026-03-01" })).rejects.toThrow(/31 dias/);
    expect(await consultar("consultar_expediente", { desde: "2026-01-05", ate: "2026-01-11" })).toMatchObject({ pessoas: [], observacao: "Nenhuma meta nem hora registrada no período." });
    // Data que não existe não passa da conferência da entrada.
    expect(acharFerramenta("consultar_expediente")!.esquema.safeParse({ desde: "2026-02-30" }).success).toBe(false);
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

  it("toda ferramenta só consulta, tem nome único e uma entrada que recusa o que não conhece", () => {
    const nomes = FERRAMENTAS.map((f) => f.definicao.name);
    expect(new Set(nomes).size).toBe(nomes.length);
    for (const f of FERRAMENTAS) {
      expect(f.definicao.name).toMatch(/^consultar_/);
      expect(f.definicao.input_schema.type).toBe("object");
      // Quem aceita `limite` recusa um número fora do teto, em vez de devolver a base inteira.
      const propriedades = (f.definicao.input_schema.properties ?? {}) as Record<string, unknown>;
      if ("limite" in propriedades) {
        expect(f.esquema.safeParse({ busca: "x", limite: 50 }).success).toBe(true);
        expect(f.esquema.safeParse({ busca: "x", limite: 5000 }).success).toBe(false);
      }
    }
    expect(FERRAMENTAS.filter((f) => "limite" in ((f.definicao.input_schema.properties ?? {}) as object))).toHaveLength(6);
    // Não existe ferramenta para o Financeiro.
    expect(nomes.join(" ")).not.toMatch(/financeiro|caixa|dre/i);
  });
});
