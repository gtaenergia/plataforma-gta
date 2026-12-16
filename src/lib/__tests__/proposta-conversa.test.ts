import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { User } from "@/lib/users/types";

/**
 * A Proposta com IA em forma de conversa (pedido do dono, 16/12/2026): as
 * regras, o registro compartilhado, o turno com um cliente da API de mentira,
 * os cartões (configurador, envio, revisão, outra proposta) e a conversão das
 * propostas antigas do formulário. Os stores são os de verdade, num diretório
 * temporário; os moldes .docx são copiados para lá.
 */

// Importa rotas e geradores de .docx inteiros: com a bateria toda rodando, passa dos 5 s padrão.
vi.setConfig({ testTimeout: 60_000 });

// O configurador Solar lê a fatura com o cliente da plataforma (criarCliente).
const h = vi.hoisted(() => ({ cliente: null as unknown }));
vi.mock("@/lib/proposta-ia/servidor", async (original) => ({ ...(await original<object>()), criarCliente: () => h.cliente }));

const AGORA = new Date("2026-12-16T15:00:00.000Z");
const HOJE = "2026-12-16";
const USO = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

const usuario = (email: string, name: string, role: "admin" | "member"): User =>
  ({ id: email, email, name, role, active: true, mustChangePassword: false, passwordHash: "x", comercial: false, financeiro: false, criadoEm: "", atualizadoEm: "" }) as unknown as User;
const ANA = usuario("ana@gta.com", "Ana Souza", "admin");
const BRUNO = usuario("bruno@gta.com", "Bruno Lima", "member");

type Mensagem = { content: unknown[]; stop_reason?: string };
function fluxo(mensagem: Mensagem, pedacos: string[] = []) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const text of pedacos) yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } };
    },
    finalMessage: async () => ({ id: "msg_1", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", usage: USO, ...mensagem }),
  };
}
const texto = (t: string) => fluxo({ content: [{ type: "text", text: t }] }, [t]);
let seqTool = 0;
const ferramenta = (name: string, input: unknown) =>
  fluxo({ stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: `toolu_${++seqTool}`, name, input }] });

function clienteCom(respostas: (ReturnType<typeof fluxo> | Error)[]) {
  const pedidos: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const stream = vi.fn((params: unknown) => {
    pedidos.push(JSON.parse(JSON.stringify(params)));
    const r = respostas.shift();
    if (!r) throw new Error("o teste não previu este pedido");
    if (r instanceof Error) throw r;
    return r;
  });
  const upload = vi.fn(async () => ({ id: `file_${Math.random().toString(36).slice(2)}` }));
  return { cliente: { beta: { messages: { stream } }, files: { upload } } as never, pedidos, upload };
}

let cwdOriginal: string;
let tmp: string;

beforeAll(() => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proposta-conversa-"));
  // Os moldes são lidos pelo caminho relativo ao diretório de trabalho.
  for (const f of fs.readdirSync(path.join(cwdOriginal, "src/services/_shared")).filter((n) => n.endsWith(".docx"))) {
    fs.mkdirSync(path.join(tmp, "src/services/_shared"), { recursive: true });
    fs.copyFileSync(path.join(cwdOriginal, "src/services/_shared", f), path.join(tmp, "src/services/_shared", f));
  }
  process.chdir(tmp);
});
afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function rodarTurno(conversaId: string, cliente: never, textoDaPessoa: string, quem = { email: ANA.email, nome: ANA.name }, anexos: string[] = []) {
  const { turno } = await import("@/lib/proposta-ia/conversa/turno");
  const eventos: { tipo: string; [k: string]: unknown }[] = [];
  for await (const e of turno({ conversaId, quem, texto: textoDaPessoa, anexos, cliente, agora: AGORA })) eventos.push(e as never);
  return eventos;
}

async function novaConversa() {
  const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
  const { ENGENHEIRO_PADRAO } = await import("@/lib/proposta-ia/conversa/regras");
  return getConversasStore().criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, estado: { dados: { engenheiroResponsavel: ENGENHEIRO_PADRAO }, figuras: [], versaoDocumento: 0 }, piso: 1, agora: AGORA });
}

const DOC = {
  titulo: "PROPOSTA TÉCNICA E COMERCIAL — INSPEÇÃO TERMOGRÁFICA",
  objeto: "Inspeção termográfica dos quadros elétricos da Padaria Modelo, com relatório técnico das anomalias encontradas.",
  itens: [{ descricao: "Inspeção termográfica e relatório técnico", valor: 3500, condicao: "50% na contratação e 50% na entrega do relatório" }],
  observacoes: ["Serviços conforme normas técnicas vigentes.", "Acesso aos quadros por conta do cliente."],
  prazoExecucao: "10 dias após a aprovação da proposta",
};
const DADOS = { clienteNome: "Padaria Modelo", cidadeUf: "Goiânia/GO", tipoServico: "Inspeção termográfica", valorTotal: 3500, prazoExecucao: "10 dias após a aprovação" };

describe("regras", () => {
  it("o título é o número reservado até haver cliente e serviço; depois, a referência; e congela no envio", async () => {
    const { tituloDaConversa, referenciaDaConversa } = await import("@/lib/proposta-ia/conversa/regras");
    const base = { ano: 2026, seq: 7, estado: { dados: {}, figuras: [], versaoDocumento: 0 } };
    expect(tituloDaConversa(base)).toBe("Nova proposta nº 007/2026");
    const comDados = { ...base, estado: { ...base.estado, dados: { clienteNome: "Padaria Modelo", tipoServico: "SPDA e gerenciamento de risco" } } };
    expect(referenciaDaConversa(comDados)).toBe("GTA-2026-PADARIAMODELO-SPDA-007");
    const enviada = { ...comDados, estado: { ...comDados.estado, dados: { clienteNome: "Outro Cliente", tipoServico: "Perícia técnica" }, envio: { orcamentoId: "x", referencia: "GTA-2026-PADARIAMODELO-SPDA-007", revisao: 0, versaoEnviada: 1, enviadoEm: "", enviadoPor: "" } } };
    expect(tituloDaConversa(enviada)).toBe("GTA-2026-PADARIAMODELO-SPDA-007");
  });

  it("o que falta para redigir, e o configurador pendente enquanto a pessoa não escolheu", async () => {
    const { faltando, configuradorPendente } = await import("@/lib/proposta-ia/conversa/regras");
    expect(faltando({ engenheiroResponsavel: "Tito Alves Pereira" })).toEqual(["o cliente", "a cidade/UF", "o tipo de serviço", "o valor da proposta", "o prazo de execução"]);
    expect(faltando({ ...DADOS, engenheiroResponsavel: "X" })).toEqual([]);
    const spda = { dados: { tipoServico: "SPDA e gerenciamento de risco" }, figuras: [], versaoDocumento: 0 };
    expect(configuradorPendente(spda)).toBe("spda");
    expect(configuradorPendente({ ...spda, configurador: { chave: "spda", situacao: "recusado" as const } })).toBeNull();
    expect(configuradorPendente({ dados: { tipoServico: "Inspeção termográfica" }, figuras: [], versaoDocumento: 0 })).toBeNull();
  });

  it("o documento: a soma dos itens é o valor que a pessoa disse, e nada de menção a IA", async () => {
    const { conferirDocumento } = await import("@/lib/proposta-ia/conversa/regras");
    expect(conferirDocumento(DOC, DADOS).ok).toBe(true);
    const caro = conferirDocumento({ ...DOC, itens: [{ ...DOC.itens[0], valor: 4000 }] }, DADOS);
    expect(caro.ok).toBe(false);
    expect(!caro.ok && caro.problemas[0]).toContain("diferente do valor da proposta");
    const ia = conferirDocumento({ ...DOC, objeto: "Texto gerado por inteligência artificial." }, DADOS);
    expect(!ia.ok && ia.problemas.join()).toContain("inteligência artificial");
  });

  it("os dados da conversa viram uma proposta com IA que o serviço valida e monta", async () => {
    const { dadosDaPropostaIa } = await import("@/lib/proposta-ia/conversa/regras");
    const { montarFormData } = await import("@/lib/proposta-ia/estado");
    const { getService } = await import("@/services/registry");
    const d = dadosDaPropostaIa({ seq: 12, estado: { dados: { ...DADOS, engenheiroResponsavel: "Tito Alves Pereira" }, documento: { ...DOC, itens: DOC.itens }, figuras: [], versaoDocumento: 1 } }, HOJE);
    const form = montarFormData(d as never);
    const r = getService("proposta-ia")!.zodSchema.safeParse(form);
    expect(r.success).toBe(true);
    expect(form.referenciaSeq).toBe(12);
    expect(form.prefixoReferencia).toBe("TERMO");
  });
});

describe("registro compartilhado", () => {
  it("números únicos no ano, a partir do piso; o número preferido de uma proposta antiga é mantido se estiver livre", async () => {
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const s = getConversasStore();
    const [a, b] = await Promise.all([
      s.criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, piso: 40, agora: AGORA }),
      s.criar({ criadoPor: BRUNO.email, criadoPorNome: BRUNO.name, piso: 40, agora: AGORA }),
    ]);
    expect(new Set([a.seq, b.seq]).size).toBe(2);
    expect(Math.min(a.seq, b.seq)).toBeGreaterThanOrEqual(40);
    const p = await s.criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, seqPreferido: { ano: 2026, seq: 3 }, agora: AGORA });
    expect(p.seq).toBe(3);
    const repetido = await s.criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, seqPreferido: { ano: 2026, seq: 3 }, agora: AGORA });
    expect(repetido.seq).not.toBe(3);
  });

  it("uma resposta por vez (trava), mensagens só acrescentadas em ordem, e o clique num cartão vale uma vez", async () => {
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const s = getConversasStore();
    const c = await novaConversa();
    expect(await s.travar(c.id, ANA.email, 60)).toBe(true);
    expect(await s.travar(c.id, BRUNO.email, 60)).toBe(false);
    await s.soltar(c.id, BRUNO.email); // quem não travou não solta
    expect(await s.travar(c.id, BRUNO.email, 60)).toBe(false);
    await s.soltar(c.id, ANA.email);
    expect(await s.travar(c.id, BRUNO.email, 60)).toBe(true);
    await s.soltar(c.id, BRUNO.email);

    const m1 = await s.acrescentar(c.id, { papel: "pessoa", autorEmail: ANA.email, autorNome: ANA.name, texto: "um", anexos: [], cartoes: [] });
    const m2 = await s.acrescentar(c.id, { papel: "pessoa", autorEmail: BRUNO.email, autorNome: BRUNO.name, texto: "dois", anexos: [], cartoes: [] });
    expect(m2.ordem).toBeGreaterThan(m1.ordem);
    expect((await s.mensagens(c.id, m1.ordem)).map((m) => m.texto)).toEqual(["dois"]);

    const cartao = await s.criarCartao({ conversaId: c.id, tipo: "enviar", titulo: "Enviar?", linhas: [], botaoConfirmar: "Enviar", botaoCancelar: "Não", dados: {} });
    const [x, y] = await Promise.all([s.resolverCartao(cartao.id, "confirmado", { email: ANA.email, nome: ANA.name }), s.resolverCartao(cartao.id, "cancelado", { email: BRUNO.email, nome: BRUNO.name })]);
    expect([x, y].filter(Boolean)).toHaveLength(1);
  });
});

describe("turno", () => {
  it("registra os dados, redige, grava a proposta e a resposta; o pedido vai com cache nas instruções e o contexto depois dele", async () => {
    const c = await novaConversa();
    const { cliente, pedidos } = clienteCom([
      ferramenta("registrar_dados", DADOS),
      ferramenta("atualizar_documento", DOC),
      texto("Redigi a proposta de inspeção termográfica. Confira o documento ao lado."),
    ]);
    const eventos = await rodarTurno(c.id, cliente, "Proposta de termografia para a Padaria Modelo, em Goiânia/GO, R$ 3.500,00, prazo de 10 dias.");

    expect(pedidos[0].system[0].text).toContain("monta propostas técnicas e comerciais junto com a equipe");
    expect(pedidos[0].system[0].cache_control).toEqual({ type: "ephemeral" });
    expect(pedidos[0].system[1].cache_control).toBeUndefined();
    expect(pedidos[0].system[1].text).toContain("Quem escreveu a última mensagem: Ana Souza");
    expect(pedidos[0].tool_choice).toBeUndefined();
    expect(pedidos[0].messages.at(-1).content).toContain("[Ana Souza]: Proposta de termografia");
    expect(pedidos[0].tools.map((t: { name: string }) => t.name)).toContain("preparar_configurador");

    expect(eventos.filter((e) => e.tipo === "documento")).toHaveLength(1);
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const depois = (await getConversasStore().get(c.id))!;
    expect(depois.titulo).toBe(`GTA-2026-PADARIAMODELO-TERMO-${String(depois.seq).padStart(3, "0")}`);
    expect(depois.estado.documento?.titulo).toBe(DOC.titulo);
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const proposta = (await getPropostaStore().get(depois.propostaId!))!;
    expect(proposta.serviceKey).toBe("proposta-ia");
    expect(proposta.referencia).toBe(depois.titulo);

    const mensagens = await getConversasStore().mensagens(c.id);
    expect(mensagens.map((m) => m.papel)).toEqual(["pessoa", "plataforma"]);
    expect(mensagens[1].texto).toContain("Redigi a proposta");
    expect(mensagens[1].documentoVersao).toBe(1);
  });

  it("o preço: documento com soma diferente do valor registrado volta como erro para o modelo corrigir", async () => {
    const c = await novaConversa();
    const { cliente, pedidos } = clienteCom([
      ferramenta("registrar_dados", DADOS),
      ferramenta("atualizar_documento", { ...DOC, itens: [{ ...DOC.itens[0], valor: 9999 }] }),
      texto("Preciso confirmar o valor."),
    ]);
    await rodarTurno(c.id, cliente, "Termografia para a Padaria Modelo.");
    const resultado = pedidos[2].messages.at(-1).content[0];
    expect(resultado.is_error).toBe(true);
    expect(resultado.content).toContain("diferente do valor da proposta");
  });

  it("serviço com configurador: não redige antes de oferecer; a oferta é um cartão e nada é aberto", async () => {
    const c = await novaConversa();
    const { cliente, pedidos } = clienteCom([
      ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }),
      ferramenta("atualizar_documento", DOC),
      ferramenta("preparar_configurador", { campos: {} }),
      texto("Quer montar no configurador de SPDA?"),
    ]);
    const eventos = await rodarTurno(c.id, cliente, "SPDA para a Padaria Modelo.");
    expect(pedidos[2].messages.at(-1).content[0].content).toContain("ofereça-o com preparar_configurador");
    const cartoes = eventos.filter((e) => e.tipo === "cartao");
    expect(cartoes).toHaveLength(1);
    expect((cartoes[0].cartao as { titulo: string; botaoConfirmar: string }).botaoConfirmar).toBe("Abrir o configurador");
    expect(JSON.stringify(cartoes[0])).not.toContain('"dados"');
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const final = (await getConversasStore().mensagens(c.id)).at(-1)!;
    expect(final.cartoes).toHaveLength(1);
  });

  it("o histórico vem do banco, com o nome de quem escreveu; a resposta interrompida fica gravada", async () => {
    const c = await novaConversa();
    const um = clienteCom([texto("Qual é o cliente?")]);
    await rodarTurno(c.id, um.cliente, "Preciso de uma proposta.");
    const controle = new AbortController();
    const dois = clienteCom([
      {
        async *[Symbol.asyncIterator]() {
          yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Começando a respos" } };
          controle.abort();
          throw new Error("abortado");
        },
        finalMessage: async () => ({}),
      } as never,
    ]);
    const { turno } = await import("@/lib/proposta-ia/conversa/turno");
    await expect(async () => {
      for await (const e of turno({ conversaId: c.id, quem: { email: BRUNO.email, nome: BRUNO.name }, texto: "É a Padaria Modelo.", anexos: [], cliente: dois.cliente, sinal: controle.signal, agora: AGORA })) void e;
    }).rejects.toThrow();
    const msgs = dois.pedidos[0].messages;
    expect(msgs[0].content).toBe("[Ana Souza]: Preciso de uma proposta.");
    expect(msgs[1]).toEqual({ role: "assistant", content: "Qual é o cliente?" });
    expect(msgs[2].content).toBe("[Bruno Lima]: É a Padaria Modelo.");
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const ultima = (await getConversasStore().mensagens(c.id)).at(-1)!;
    expect(ultima.papel).toBe("plataforma");
    expect(ultima.texto).toBe("Começando a respos\n\n(Resposta interrompida.)");
  });

  it("anexo de texto vai como documento de texto; o que não se lê vai só pelo nome", async () => {
    const c = await novaConversa();
    const { registrarAnexo } = await import("@/lib/proposta-ia/conversa/anexos");
    const txt = await registrarAnexo({ conversaId: c.id, nome: "escopo.txt", bytes: Buffer.from("Quadros QGBT e QD-01 a QD-04."), onde: { url: "x", blob: false }, quem: { email: ANA.email, nome: ANA.name } });
    const dwg = await registrarAnexo({ conversaId: c.id, nome: "planta.dwg", bytes: Buffer.from("AC1027" + "\0".repeat(20)), onde: { url: "y", blob: false }, quem: { email: ANA.email, nome: ANA.name } });
    expect(txt.leitura).toBe("texto");
    expect(dwg.leitura).toBe("sem_leitura");
    const { cliente, pedidos } = clienteCom([texto("Recebi.")]);
    await rodarTurno(c.id, cliente, "Segue o escopo.", undefined, [txt.id, dwg.id]);
    const conteudo = pedidos[0].messages.at(-1).content;
    expect(conteudo[0]).toMatchObject({ type: "document", source: { type: "text", media_type: "text/plain" }, title: "escopo.txt" });
    expect(conteudo[1].text).toContain('Anexo "planta.dwg"');
    expect(pedidos[0].system[1].text).toContain("SEM LEITURA");
  });
});

describe("cartões", () => {
  async function conversaRedigida() {
    const c = await novaConversa();
    const { cliente } = clienteCom([ferramenta("registrar_dados", DADOS), ferramenta("atualizar_documento", DOC), texto("Pronto.")]);
    await rodarTurno(c.id, cliente, "Termografia para a Padaria Modelo.");
    return c;
  }
  async function cartaoDe(conversaId: string, nome: string, input: unknown = {}) {
    const { cliente } = clienteCom([ferramenta(nome, input), texto("Confirme no cartão.")]);
    const eventos = await rodarTurno(conversaId, cliente, "Pode seguir.");
    return (eventos.find((e) => e.tipo === "cartao")!.cartao as { id: string }).id;
  }

  it("enviar: sem permissão recusa e o cartão volta a pendente; com permissão gera, cria a aprovação em revisão com a Rev 00 e congela o título", async () => {
    const c = await conversaRedigida();
    const id = await cartaoDe(c.id, "enviar_para_aprovacao");
    const { resolverCartao, AcaoRecusada } = await import("@/lib/proposta-ia/conversa/acoes");
    await expect(resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: BRUNO })).rejects.toBeInstanceOf(AcaoRecusada);
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const voltou = (await getConversasStore().cartao(id))!;
    expect(voltou.situacao).toBe("pendente");
    expect(voltou.erro).toContain("não tem permissão");

    const r = await resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: ANA });
    expect(r.destino).toMatch(/^\/aprovacoes\//);
    const conversa = (await getConversasStore().get(c.id))!;
    expect(conversa.estado.envio?.revisao).toBe(0);
    const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
    const orc = (await getOrcamentoStore().get(conversa.estado.envio!.orcamentoId))!;
    expect(orc.estacao).toBe("em_revisao");
    expect(orc.valor).toBe(3500);
    expect(orc.anexos.map((a) => [a.revisao, a.tipo])).toEqual([[0, "docx"]]);
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const p = (await getPropostaStore().get(conversa.propostaId!))!;
    expect(p.status).toBe("gerada");
    expect(p.formGerado).toBeTruthy();
    expect(conversa.titulo).toBe(conversa.estado.envio!.referencia);
    // O clique duplo não envia duas vezes.
    await expect(resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: ANA })).rejects.toThrow(/já foi confirmado/);
    expect((await getConversasStore().mensagens(c.id)).at(-1)!.papel).toBe("registro");
  });

  it("nova revisão: o documento mudou, a Rev 01 vai em .docx, o valor da aprovação muda; aprovada, recusa até reabrir", async () => {
    const c = await conversaRedigida();
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });

    const novo = { ...DOC, itens: [{ ...DOC.itens[0], valor: 4200 }] };
    const muda = clienteCom([ferramenta("registrar_dados", { valorTotal: 4200 }), ferramenta("atualizar_documento", novo), texto("Valor alterado de R$ 3.500,00 para R$ 4.200,00.")]);
    await rodarTurno(c.id, muda.cliente, "O valor passa a ser R$ 4.200,00.");
    const rev = await cartaoDe(c.id, "enviar_nova_revisao", { resumo: "Valor de R$ 3.500,00 para R$ 4.200,00." });
    await resolverCartao({ conversaId: c.id, cartaoId: rev, acao: "confirmar", me: ANA });

    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const conversa = (await getConversasStore().get(c.id))!;
    const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
    const orc = (await getOrcamentoStore().get(conversa.estado.envio!.orcamentoId))!;
    expect(orc.anexos.map((a) => a.revisao)).toEqual([0, 1]);
    expect(orc.valor).toBe(4200);
    expect(orc.historico.at(-1)!.mensagem).toContain("Rev 01 enviada pela conversa");
    expect(conversa.estado.envio!.revisao).toBe(1);

    await getOrcamentoStore().update(orc.id, { estacao: "aprovado" });
    const outra = clienteCom([ferramenta("atualizar_documento", { ...novo, prazoExecucao: "15 dias após a aprovação" }), texto("Prazo ajustado.")]);
    await rodarTurno(c.id, outra.cliente, "Prazo de 15 dias.");
    const recusa = clienteCom([ferramenta("enviar_nova_revisao", { resumo: "Prazo." }), texto("Não dá.")]);
    await rodarTurno(c.id, recusa.cliente, "Envie.");
    expect(recusa.pedidos[1].messages.at(-1).content[0].content).toContain("Quem aprova precisa reabri-la");
  });

  it("configurador: aceitar cria o rascunho do configurador com o que foi dito; recusar segue na conversa", async () => {
    const { CAMPOS_POR_CONFIGURADOR } = await import("@/lib/proposta-ia/campos-configurador");
    const campo = CAMPOS_POR_CONFIGURADOR.spda?.find((f) => f.tipo === "numero");
    const c = await novaConversa();
    const { cliente } = clienteCom([ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }), texto("Anotado.")]);
    await rodarTurno(c.id, cliente, "SPDA para a Padaria Modelo.");
    const id = await cartaoDe(c.id, "preparar_configurador", { campos: campo ? { [campo.chave]: 3 } : {} });
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: BRUNO });
    expect(r.destino).toMatch(/^\/nova\/spda\?proposta=/);
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const p = (await getPropostaStore().get(r.destino!.split("=")[1]))!;
    expect(p.serviceKey).toBe("spda");
    expect(p.dados.clienteNome).toBe("Padaria Modelo");
    if (campo) expect(p.dados[campo.chave]).toBeDefined();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    expect((await getConversasStore().get(c.id))!.estado.configurador).toMatchObject({ chave: "spda", situacao: "aceito" });

    const outra = await novaConversa();
    const um = clienteCom([ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }), texto("Anotado.")]);
    await rodarTurno(outra.id, um.cliente, "SPDA.");
    const id2 = await cartaoDe(outra.id, "preparar_configurador", { campos: {} });
    const r2 = await resolverCartao({ conversaId: outra.id, cartaoId: id2, acao: "cancelar", me: ANA });
    expect(r2.continuar).toContain("continuar aqui");
    expect((await getConversasStore().get(outra.id))!.estado.configurador).toMatchObject({ situacao: "recusado" });
  });

  it("pedido do CRM: o rascunho vazio vira conversa sem se passar por proposta antiga, e o valor enviado volta à negociação", async () => {
    const { getNegociacaoStore } = await import("@/lib/crm/negociacoes-store");
    const neg = await getNegociacaoStore().create({
      nome: "Termografia da padaria", funilId: "f", etapaId: "e", valor: 3000,
      empresaId: "", empresaNome: "Padaria Modelo", contatoIds: [],
      responsavel: "comercial@exemplo.com", responsavelNome: "Comercial", fonteId: "", fonteNome: "",
      situacao: "aberta", motivoPerdaId: "", motivoPerdaNome: "", previsao: "", qualificacao: 0,
      produtos: [], campos: {}, anotacoes: [], fechadoEm: "", fechadoPor: "", criadoPor: "comercial@exemplo.com",
    } as Parameters<ReturnType<typeof getNegociacaoStore>["create"]>[0]);
    const { getPropostaStore } = await import("@/lib/propostas/store");
    // Como /api/crm/montar-proposta faz: rascunho vazio com o elo.
    const rascunho = await getPropostaStore().create({
      serviceKey: "proposta-ia", cliente: "Padaria Modelo", referencia: "", status: "rascunho", manual: false,
      dados: { negociacaoId: neg.id, clienteNome: "Padaria Modelo" }, criadoPor: ANA.email,
    });
    const { conversaDaProposta } = await import("@/lib/proposta-ia/conversa/migracao");
    const c = (await conversaDaProposta(rascunho.id, ANA))!;
    expect(c.estado.dados).toMatchObject({ clienteNome: "Padaria Modelo", negociacaoId: neg.id, engenheiroResponsavel: "Tito Alves Pereira" });
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    expect((await getConversasStore().mensagens(c.id)).map((m) => m.texto)).toEqual([
      "Proposta aberta pela negociação do CRM. Quando for enviada, o valor volta para a negociação.",
    ]);
    // O número segue a numeração das propostas com IA, sem repetir.
    const numeros = (await getConversasStore().listar(500)).map((x) => x.seq);
    expect(numeros.filter((n) => n === c.seq)).toHaveLength(1);

    const um = clienteCom([ferramenta("registrar_dados", { ...DADOS, valorTotal: 4800 }), ferramenta("atualizar_documento", { ...DOC, itens: [{ ...DOC.itens[0], valor: 4800 }] }), texto("Pronto.")]);
    await rodarTurno(c.id, um.cliente, "Termografia, R$ 4.800,00.");
    const id = await cartaoDe(c.id, "enviar_para_aprovacao");
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    await resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: ANA });
    expect((await getConversasStore().get(c.id))!.propostaId).toBe(rascunho.id);
    const depois = (await getNegociacaoStore().get(neg.id))!;
    expect(depois.valor).toBe(4800);
  });

  it("Solar: aceitar lê a fatura anexada e abre o configurador com consumo, município, tarifa e o padrão da plataforma", async () => {
    const c = await novaConversa();
    const um = clienteCom([ferramenta("registrar_dados", { clienteNome: "Residência Moreira", cidadeUf: "Goiânia/GO", tipoServico: "Energia solar fotovoltaica" }), texto("Anotado.")]);
    await rodarTurno(c.id, um.cliente, "Solar para a Residência Moreira. Prever 20% a mais por causa de ar-condicionado novo.");
    const { registrarAnexo, salvarOriginal } = await import("@/lib/proposta-ia/conversa/anexos");
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
    const onde = await salvarOriginal(c.id, "fatura1", "fatura-outubro.pdf", "application/pdf", pdf);
    const fatura = await registrarAnexo({ conversaId: c.id, id: "fatura1", nome: "fatura-outubro.pdf", bytes: pdf, onde, quem: { email: ANA.email, nome: ANA.name } });
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    await getConversasStore().acrescentar(c.id, { papel: "pessoa", autorEmail: ANA.email, autorNome: ANA.name, texto: "Segue a fatura.", anexos: [fatura.id], cartoes: [] });

    const oferta = clienteCom([ferramenta("preparar_configurador", { campos: { tipoTelhado: "colonial" } }), texto("Quer abrir o configurador?")]);
    const eventos = await rodarTurno(c.id, oferta.cliente, "Pode seguir.");
    const cartao = eventos.find((e) => e.tipo === "cartao")!.cartao as { id: string; linhas: string[] };
    expect(cartao.linhas.join("\n")).toContain("fatura-outubro.pdf");
    expect(cartao.linhas.join("\n")).not.toContain("tipoTelhado");

    const leitura = {
      consumoMensal: Array.from({ length: 12 }, (_, i) => ({ mes: i + 1, kwh: 250 + i * 5 })),
      municipio: "Goiânia", uf: "GO", tipoConexao: "mono", distribuidora: "Equatorial GO", subgrupo: "B1", tarifaEnergia: 0.95,
      margemSeguranca: 20, tipoTelhado: "Colonial", valorKit: 0, potenciaModulo: 0, tipoInversor: "", observacoes: [],
    };
    const leitor = clienteCom([texto(JSON.stringify(leitura))]);
    h.cliente = leitor.cliente;
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: cartao.id, acao: "confirmar", me: ANA });
    expect(r.destino).toMatch(/^\/nova\/solar\?proposta=/);
    // A fatura já subiu para a API quando o modelo a leu na conversa: a leitura reaproveita o mesmo arquivo.
    expect(oferta.upload).toHaveBeenCalledTimes(1);
    expect(leitor.upload).not.toHaveBeenCalled();
    const doc = leitor.pedidos[0].messages[0].content[0];
    expect(doc).toMatchObject({ type: "document", source: { type: "file" } });
    expect(JSON.stringify(oferta.pedidos[0].messages)).toContain(doc.source.file_id);
    expect(leitor.pedidos[0].messages[0].content.at(-1).text).toContain("ar-condicionado");
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const p = (await getPropostaStore().get(r.destino!.split("=")[1]))!;
    expect(p.serviceKey).toBe("solar");
    expect(p.dados).toMatchObject({ clienteNome: "Residência Moreira", municipio: "GOIANIA - GO", tarifaEnergia: "0,95", margemSeguranca: 20, tipoTelhado: "Colonial" });
    expect(p.dados.consumo).toHaveLength(12);
    for (const k of ["fator", "viagens", "eficiencia", "overloadDesejado"]) expect(typeof p.dados[k]).toBe("number");
    expect(p.referencia).toMatch(new RegExp(`-SOLAR-${String(c.seq).padStart(3, "0")}$`));
  });

  it("outra proposta: a proposta antiga do formulário vira conversa com o histórico dela", async () => {
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const antiga = await getPropostaStore().create({
      serviceKey: "proposta-ia",
      cliente: "Escola Horizonte",
      referencia: "GTA-2026-ESCOLAHORIZONTE-CONSULT-021",
      status: "rascunho",
      manual: false,
      criadoPor: BRUNO.email,
      dados: {
        clienteNome: "Escola Horizonte", cidadeUf: "Anápolis/GO", engenheiroResponsavel: "Tito Alves Pereira", tipoServico: "Consultoria técnica", valorTotal: 8000,
        cond: { modo: "combinar", parcelas: [] }, prazoExecucao: "30 dias", validadeDias: 20, dataEmissao: "2026-11-10", referenciaSeq: 21, descricao: "Consultoria para a reforma elétrica.", anexos: [],
        rascunho: { ...DOC, titulo: "PROPOSTA TÉCNICA E COMERCIAL — CONSULTORIA TÉCNICA", itens: [{ descricao: "Consultoria", valor: 8000, condicao: "" }] },
        conversa: [{ papel: "pessoa", texto: "Tire a observação de ART.", em: "2026-11-10T12:00:00.000Z" }, { papel: "plataforma", texto: "Observação retirada.", em: "2026-11-10T12:01:00.000Z" }],
      },
    });
    const c = await conversaRedigida();
    const id = await cartaoDe(c.id, "abrir_conversa_da_proposta", { referencia: "CONSULT-021" });
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: ANA });
    expect(r.destino).toMatch(/^\/nova\/proposta-ia\//);
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const migrada = (await getConversasStore().porProposta(antiga.id))!;
    expect(migrada.seq).toBe(21);
    expect(migrada.titulo).toBe("GTA-2026-ESCOLAHORIZONTE-CONSULT-021");
    const msgs = await getConversasStore().mensagens(migrada.id);
    expect(msgs.map((m) => [m.papel, m.texto])).toEqual([
      ["registro", "Proposta trazida do formulário anterior. A conversa continua daqui."],
      ["pessoa", "Consultoria para a reforma elétrica."],
      ["pessoa", "Tire a observação de ART."],
      ["plataforma", "Observação retirada."],
    ]);
    // A conversa de origem não ganha registro: ir a outra conversa não é fato dela.
    expect((await getConversasStore().mensagens(c.id)).at(-1)!.papel).toBe("plataforma");
  });
});
