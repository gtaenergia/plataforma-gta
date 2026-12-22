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
const h = vi.hoisted(() => ({ cliente: null as unknown, usuario: null as unknown }));
vi.mock("@/lib/proposta-ia/servidor", async (original) => ({ ...(await original<object>()), criarCliente: () => h.cliente }));
// As rotas de Propostas (exclusão) leem quem está logado.
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.usuario, requirePageUser: async () => h.usuario }));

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
  return getConversasStore().criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, estado: { dados: { engenheiroResponsavel: ENGENHEIRO_PADRAO }, figuras: [], versaoDocumento: 0 }, agora: AGORA });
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
    const d = dadosDaPropostaIa({ ano: 2026, seq: 12, estado: { dados: { ...DADOS, engenheiroResponsavel: "Tito Alves Pereira" }, documento: { ...DOC, itens: DOC.itens }, figuras: [], versaoDocumento: 1 } }, HOJE);
    const form = montarFormData(d as never);
    const r = getService("proposta-ia")!.zodSchema.safeParse(form);
    expect(r.success).toBe(true);
    expect(form.referenciaSeq).toBe(12);
    expect(form.prefixoReferencia).toBe("TERMO");
  });
});

describe("registro compartilhado", () => {
  it("números únicos no ano, na contagem única; o número preferido de uma proposta antiga é mantido se estiver livre", async () => {
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const s = getConversasStore();
    const [a, b] = await Promise.all([
      s.criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, agora: AGORA }),
      s.criar({ criadoPor: BRUNO.email, criadoPorNome: BRUNO.name, agora: AGORA }),
    ]);
    expect(new Set([a.seq, b.seq]).size).toBe(2);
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

  it("nome e descrição de anexo com quebra de linha não abrem linha nova no texto ao modelo, nem os guardados antes da limpeza", async () => {
    const c = await novaConversa();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const { contextoDaConversa } = await import("@/lib/proposta-ia/conversa/prompt");
    const { montarHistorico } = await import("@/lib/proposta-ia/conversa/turno");
    const FALSA = "# Envio";
    const sujo = (leitura: "texto" | "sem_leitura") => ({
      id: `anexo-${leitura}`, conversaId: c.id, nome: `nota\n${FALSA}\u2028fim.zip`, contentType: "application/zip", tamanho: 10, url: "x", blob: false,
      leitura, descricao: `Compactado com 1 arquivo: a\r\n${FALSA}\n${"x".repeat(5000)}`, enviadoPor: ANA.email, enviadoPorNome: ANA.name, enviadoEm: AGORA.toISOString(), ...(leitura === "texto" ? { texto: "corpo" } : {}),
    });
    const anexos = [sujo("texto"), sujo("sem_leitura")] as never[];
    const m = await getConversasStore().acrescentar(c.id, { papel: "pessoa", autorEmail: ANA.email, autorNome: ANA.name, texto: "Segue.", anexos: ["anexo-texto", "anexo-sem_leitura"], cartoes: [] });
    const contexto = contextoDaConversa({ conversa: c, anexos, hoje: HOJE, quem: { nome: ANA.name } });
    const historico = await montarHistorico([m], anexos, clienteCom([]).cliente);
    const blocos = historico.flatMap((x) => x.content as { type: string; text?: string; title?: string }[]).map((b) => b.title ?? b.text ?? "");
    expect(blocos.filter((b) => b.includes("nota"))).toHaveLength(2);
    for (const t of [contexto, ...blocos]) {
      expect(t.split(/[\n\r\u2028]/)).not.toContain(FALSA);
      expect(t).not.toContain("x".repeat(1300));
    }
    expect(contexto).toContain("- anexo-texto — nota");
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

  it("enviar: o cartão vale para o conteúdo que a pessoa viu; o que mudou depois, dado ou texto, pede um cartão novo", async () => {
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const mudancas: [string, unknown][] = [
      ["registrar_dados", { cidadeUf: "Anápolis/GO" }],
      ["atualizar_documento", { ...DOC, objeto: `${DOC.objeto} Inclui a subestação.` }],
    ];
    for (const [nome, entrada] of mudancas) {
      const c = await conversaRedigida();
      const visto = await cartaoDe(c.id, "enviar_para_aprovacao");
      const muda = clienteCom([ferramenta(nome, entrada), texto("Alterado.")]);
      await rodarTurno(c.id, muda.cliente, "Mude isto.");

      await expect(resolverCartao({ conversaId: c.id, cartaoId: visto, acao: "confirmar", me: ANA })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("mudou depois deste cartão") });
      expect((await getConversasStore().get(c.id))!.estado.envio).toBeUndefined();
      expect(await getConversasStore().cartao(visto)).toMatchObject({ situacao: "pendente", erro: expect.stringContaining("mudou depois deste cartão") });

      await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });
      expect((await getConversasStore().get(c.id))!.estado.envio?.revisao).toBe(0);
    }
  });

  it("nova revisão: o documento que mudou depois do cartão não vai", async () => {
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const c = await conversaRedigida();
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });
    const redigir = async (prazoExecucao: string) => rodarTurno(c.id, clienteCom([ferramenta("atualizar_documento", { ...DOC, prazoExecucao }), texto("Alterado.")]).cliente, "Mude o prazo.");
    await redigir("20 dias após a aprovação da proposta");
    const visto = await cartaoDe(c.id, "enviar_nova_revisao", { resumo: "Prazo de 20 dias." });
    await redigir("90 dias após a aprovação da proposta");
    await expect(resolverCartao({ conversaId: c.id, cartaoId: visto, acao: "confirmar", me: ANA })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("mudou depois deste cartão") });
    expect((await getConversasStore().get(c.id))!.estado.envio?.revisao).toBe(0);
  });

  it("enviar o que veio do configurador: gerado de novo depois do cartão, pede um cartão novo", async () => {
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const c = await novaConversa();
    await rodarTurno(c.id, clienteCom([ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }), texto("Anotado.")]).cliente, "SPDA para a Padaria Modelo.");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "preparar_configurador", { campos: {} }), acao: "confirmar", me: ANA });
    const propostaId = r.destino!.split("=")[1];
    await getPropostaStore().update(propostaId, { status: "gerada", formGerado: { clienteNome: "Padaria Modelo", valorTotal: 1000 } });
    const visto = await cartaoDe(c.id, "enviar_para_aprovacao");
    await getPropostaStore().update(propostaId, { formGerado: { clienteNome: "Padaria Modelo", valorTotal: 9000 } });
    await expect(resolverCartao({ conversaId: c.id, cartaoId: visto, acao: "confirmar", me: ANA })).rejects.toMatchObject({ status: 409, message: expect.stringContaining("mudou depois deste cartão") });
  });

  it("enviar: o cartão clicado no dia seguinte continua valendo (a data de emissão padrão é a do envio)", async () => {
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const c = await conversaRedigida();
    const id = await cartaoDe(c.id, "enviar_para_aprovacao");
    vi.useFakeTimers({ now: new Date("2027-01-05T15:00:00.000Z"), toFake: ["Date"] });
    try {
      expect((await resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: ANA })).destino).toMatch(/^\/aprovacoes\//);
    } finally {
      vi.useRealTimers();
    }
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

  it("Solar: leituras de fatura ao mesmo tempo não passam do limite por hora", async () => {
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const { getUsoStore } = await import("@/lib/assistente/uso-store");
    const { LIMITE_POR_HORA, ORIGEM_USO } = await import("@/lib/proposta-ia/config");
    const LIA = usuario("lia@gta.com", "Lia Prado", "admin");
    const cartoes: { conversaId: string; cartaoId: string }[] = [];
    for (let i = 0; i < 4; i++) {
      const c = await novaConversa();
      await rodarTurno(c.id, clienteCom([ferramenta("registrar_dados", { clienteNome: `Residência ${i}`, cidadeUf: "Goiânia/GO", tipoServico: "Energia solar fotovoltaica" }), texto("Anotado.")]).cliente, "Solar, consumo de 300 kWh por mês.");
      cartoes.push({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "preparar_configurador", { campos: {} }) });
    }
    for (let i = 0; i < LIMITE_POR_HORA - 1; i++) await getUsoStore(ORIGEM_USO).iniciar(LIA.email);
    const stream = vi.fn(() => texto("isto não é a leitura esperada"));
    h.cliente = { beta: { messages: { stream } }, files: { upload: vi.fn() } };
    const r = await Promise.allSettled(cartoes.map((x) => resolverCartao({ ...x, acao: "confirmar", me: LIA })));
    const recusados = r.filter((x) => x.status === "rejected" && (x.reason as { status: number }).status === 429);
    expect(recusados.length).toBeGreaterThanOrEqual(3);
    // Uma leitura aceita pode pedir a resposta de novo; as recusadas não chegam ao modelo.
    if (recusados.length === 4) expect(stream).not.toHaveBeenCalled();
    expect(await getUsoStore(ORIGEM_USO).contarDesde(LIA.email, new Date(Date.now() - 3_600_000).toISOString())).toBe(LIMITE_POR_HORA - 1 + 4 - recusados.length);
  });

  it("outra proposta: a proposta antiga do formulário vira conversa com o histórico dela", async () => {
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const antiga = await getPropostaStore().create({
      serviceKey: "proposta-ia",
      cliente: "Escola Horizonte",
      referencia: "GTA-2026-ESCOLAHORIZONTE-CONSULT-721",
      status: "rascunho",
      manual: false,
      criadoPor: BRUNO.email,
      dados: {
        clienteNome: "Escola Horizonte", cidadeUf: "Anápolis/GO", engenheiroResponsavel: "Tito Alves Pereira", tipoServico: "Consultoria técnica", valorTotal: 8000,
        cond: { modo: "combinar", parcelas: [] }, prazoExecucao: "30 dias", validadeDias: 20, dataEmissao: "2026-11-10", referenciaSeq: 721, descricao: "Consultoria para a reforma elétrica.", anexos: [],
        rascunho: { ...DOC, titulo: "PROPOSTA TÉCNICA E COMERCIAL — CONSULTORIA TÉCNICA", itens: [{ descricao: "Consultoria", valor: 8000, condicao: "" }] },
        conversa: [{ papel: "pessoa", texto: "Tire a observação de ART.", em: "2026-11-10T12:00:00.000Z" }, { papel: "plataforma", texto: "Observação retirada.", em: "2026-11-10T12:01:00.000Z" }],
      },
    });
    const c = await conversaRedigida();
    const id = await cartaoDe(c.id, "abrir_conversa_da_proposta", { referencia: "CONSULT-721" });
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: id, acao: "confirmar", me: ANA });
    expect(r.destino).toMatch(/^\/nova\/proposta-ia\//);
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const migrada = (await getConversasStore().porProposta(antiga.id))!;
    expect(migrada.seq).toBe(721);
    expect(migrada.titulo).toBe("GTA-2026-ESCOLAHORIZONTE-CONSULT-721");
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

  // ---------------------------------------------------------------- numeração única e exclusão (19/12/2026)

  it("contagem única: conversa, configuradores e rascunho do CRM nunca repetem o número no ano, e cada tela recebe no seu formato", async () => {
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const agora = new Date();
    const nova = () => getConversasStore().criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, agora });
    const rascunho = (serviceKey: string) =>
      getPropostaStore().create({ serviceKey, cliente: "Padaria Modelo", referencia: "", status: "rascunho", manual: false, dados: { clienteNome: "Padaria Modelo" }, criadoPor: ANA.email });
    // O caso que o dono temia: a conversa e o gerador contando separado.
    const a = await nova();
    const spda = await rascunho("spda");
    const mao = await rascunho("mao-de-obra");
    const b = await nova();
    const solar = await rascunho("solar");
    const numeros = [a.seq, Number(spda.dados.referenciaSeq), Number(mao.dados.referenciaSeq), b.seq, Number(solar.dados.referenciaSeq)];
    expect(new Set(numeros).size).toBe(numeros.length);
    expect([...numeros].sort((x, y) => x - y)).toEqual(numeros);
    // Formato da tela: SPDA e Solar leem número; Mão de obra, texto.
    expect(typeof spda.dados.referenciaSeq).toBe("number");
    expect(typeof mao.dados.referenciaSeq).toBe("string");
    expect(spda.dados.referenciaAno).toBe(a.ano);
    expect(spda.referencia).toBe(`GTA-${a.ano}-PADARIAMODELO-SPDA-${String(spda.dados.referenciaSeq).padStart(3, "0")}`);
  });

  it("contagem única: reservas ao mesmo tempo saem diferentes, excluir a última não devolve o número e uma referência digitada sobe o piso", async () => {
    const { reservarNumero, proximoNumero } = await import("@/lib/propostas/numeracao");
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const juntas = await Promise.all(Array.from({ length: 12 }, () => reservarNumero()));
    expect(new Set(juntas.map((n) => n.seq)).size).toBe(12);
    const ultima = await getPropostaStore().create({ serviceKey: "qgbt", cliente: "X", referencia: "", status: "rascunho", manual: false, dados: {}, criadoPor: ANA.email });
    await getPropostaStore().remove(ultima.id);
    expect((await reservarNumero()).seq).toBeGreaterThan(Number(ultima.dados.referenciaSeq));
    // Registrada à mão com a referência de fora: a contagem segue acima dela.
    const { ano, seq } = await proximoNumero();
    const digitado = seq + 500;
    await getPropostaStore().create({ serviceKey: "outro", cliente: "Y", referencia: `GTA-${ano}-Y-LAUDO-${digitado}`, status: "gerada", manual: true, dados: {}, criadoPor: ANA.email });
    expect((await proximoNumero()).seq).toBe(digitado + 1);
    expect((await reservarNumero()).seq).toBe(digitado + 1);
    // Referência de outro ano não conta.
    await getPropostaStore().create({ serviceKey: "outro", cliente: "W", referencia: `GTA-${ano - 1}-W-LAUDO-${digitado + 5000}`, status: "gerada", manual: true, dados: {}, criadoPor: ANA.email });
    expect((await proximoNumero()).seq).toBe(digitado + 2);
    // O ano é o de Goiânia: 31/12 às 23h30 (já 2027 em UTC) ainda é 2026.
    const { anoDe } = await import("@/lib/propostas/numero");
    expect(anoDe(new Date("2027-01-01T02:30:00.000Z"))).toBe(2026);
  });

  it("rotas de Propostas: o número da tela é só previsão; salvar de novo mantém o da plataforma; o rascunho sem número ganha um", async () => {
    h.usuario = ANA;
    const { POST } = await import("@/app/api/propostas/route");
    const { PATCH } = await import("@/app/api/propostas/[id]/route");
    const { proximoNumero } = await import("@/lib/propostas/numeracao");
    const previsto = (await proximoNumero()).seq;
    const corpo = (dados: Record<string, unknown>) => ({ method: "POST", body: JSON.stringify({ serviceKey: "spda", cliente: "Padaria Modelo", dados }) });
    const criada = (await (await POST(new Request("http://x/api/propostas", corpo({ clienteNome: "Padaria Modelo", referenciaSeq: 1 })))).json()).proposta;
    expect(criada.dados.referenciaSeq).toBe(previsto);
    const ctx = { params: Promise.resolve({ id: criada.id }) };
    const salva = (await (await PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ dados: { clienteNome: "Padaria Modelo", referenciaSeq: 1 } }) }), ctx)).json()).proposta;
    expect(salva.dados.referenciaSeq).toBe(previsto);
    // Rascunho do CRM de antes da contagem única: a referência tem o número da série antiga (004) e a tela manda o 1 dela.
    // Vale o da referência, com o ano dela, gravado agora.
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const antigo = await getPropostaStore().create({ serviceKey: "spda", cliente: "Z", referencia: "GTA-2026-Z-SPDA-004", status: "rascunho", manual: false, dados: { negociacaoId: "n1", referenciaSeq: 1 }, criadoPor: ANA.email });
    const corrigido = (await (await PATCH(new Request("http://x", { method: "PATCH", body: JSON.stringify({ dados: { clienteNome: "Z", referenciaSeq: 1 } }) }), { params: Promise.resolve({ id: antigo.id }) })).json()).proposta;
    expect(corrigido.dados).toMatchObject({ referenciaSeq: 4, referenciaAno: 2026 });
    // A tela abre a proposta de antes com o número que vale, antes de qualquer gravação.
    const outro = await getPropostaStore().create({ serviceKey: "solar", cliente: "Z", referencia: "GTA-2026-Z-SOLAR-009", status: "rascunho", manual: false, dados: { negociacaoId: "n2" }, criadoPor: ANA.email });
    const { GET } = await import("@/app/api/propostas/[id]/route");
    const aberto = (await (await GET(new Request("http://x"), { params: Promise.resolve({ id: outro.id }) })).json()).proposta;
    expect(aberto.dados).toMatchObject({ referenciaSeq: 9, referenciaAno: 2026, negociacaoId: "n2" });
    expect((await getPropostaStore().get(outro.id))!.dados.referenciaSeq).toBeUndefined();
    expect(corrigido.dados.negociacaoId).toBe("n1");
  });

  it("gerar: o documento sai com o número e o ano guardados na proposta, não com os da tela; o ano é o da reserva", async () => {
    h.usuario = ANA;
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const r = await getPropostaStore().create({ serviceKey: "spda", cliente: "Padaria Modelo", referencia: "", status: "rascunho", manual: false, dados: { clienteNome: "Padaria Modelo" }, criadoPor: ANA.email });
    const seq = Number(r.dados.referenciaSeq);
    const ano = Number(r.dados.referenciaAno);
    const { POST } = await import("@/app/api/gerar/route");
    const formData = {
      clienteNome: "Padaria Modelo", cidadeUf: "Goiânia/GO", referenciaSeq: 1, dataEmissao: `${ano + 1}-01-05`, validadeDias: 20, formaPagamento: "A combinar",
      titulo: "PROPOSTA TÉCNICA E COMERCIAL — SPDA", objeto: "Projeto de SPDA.", prazoExecucao: "20 dias", itens: [{ descricao: "Projeto", valor: "2.000,00" }], observacoes: [],
    };
    const res = await POST(new Request("http://x/api/gerar", { method: "POST", body: JSON.stringify({ serviceKey: "spda", formData, propostaId: r.id }) }));
    expect(res.status).toBe(200);
    const gerada = (await getPropostaStore().get(r.id))!;
    // Emitida em janeiro do ano seguinte, a referência continua com o ano em que o número foi reservado.
    expect(gerada.referencia).toBe(`GTA-${ano}-PADARIAMODELO-SPDA-${String(seq).padStart(3, "0")}`);
    expect(gerada.formGerado).toMatchObject({ referenciaSeq: seq, referenciaAno: ano });

    // Proposta de antes da contagem única (sem o ano nos dados), reemitida no ano seguinte: o ano e o número
    // continuam os da referência, e ela não sobe o piso do ano novo.
    const antiga = await getPropostaStore().create({
      serviceKey: "spda", cliente: "Padaria Modelo", referencia: `GTA-${ano - 1}-PADARIAMODELO-SPDA-150`, status: "gerada", manual: false,
      dados: { clienteNome: "Padaria Modelo", referenciaSeq: 150 }, criadoPor: ANA.email,
    });
    const { proximoNumero } = await import("@/lib/propostas/numeracao");
    const antes = (await proximoNumero()).seq;
    const res2 = await POST(new Request("http://x/api/gerar", { method: "POST", body: JSON.stringify({ serviceKey: "spda", formData: { ...formData, dataEmissao: `${ano}-01-08` }, propostaId: antiga.id }) }));
    expect(res2.status).toBe(200);
    const reemitida = (await getPropostaStore().get(antiga.id))!;
    expect(reemitida.referencia).toBe(`GTA-${ano - 1}-PADARIAMODELO-SPDA-150`);
    expect(reemitida.dados).toMatchObject({ referenciaSeq: 150, referenciaAno: ano - 1 });
    expect((await proximoNumero()).seq).toBe(antes);
  });

  it("o número guardado: com o ano, o dos dados; sem ele, o impresso na referência; sem referência, o dos dados com o ano de criação", async () => {
    const { numeroDaProposta } = await import("@/lib/propostas/numero");
    expect(numeroDaProposta({ referencia: "GTA-2026-X-SPDA-004", dados: { referenciaSeq: 9, referenciaAno: 2027 } })).toEqual({ seq: 9, ano: 2027 });
    expect(numeroDaProposta({ referencia: "GTA-2025-CLIENTE-2-SPDA-004", dados: { referenciaSeq: 1 } })).toEqual({ seq: 4, ano: 2025 });
    expect(numeroDaProposta({ referencia: "", dados: { referenciaSeq: "7" }, criadoEm: "2025-12-31T23:30:00.000-03:00" })).toEqual({ seq: 7, ano: 2025 });
    expect(numeroDaProposta({ referencia: "Proposta 12", dados: {} })).toBeNull();
  });

  it("a revisão de uma proposta enviada sai com a referência que foi para Aprovações, mesmo com o cliente corrigido depois", async () => {
    const { dadosDaPropostaIa } = await import("@/lib/proposta-ia/conversa/regras");
    const { montarFormData } = await import("@/lib/proposta-ia/estado");
    const { getService } = await import("@/services/registry");
    const estado = {
      dados: { ...DADOS, clienteNome: "Padaria Modelo Ltda", engenheiroResponsavel: "Tito Alves Pereira" },
      documento: DOC, figuras: [], versaoDocumento: 2,
      envio: { orcamentoId: "o1", referencia: "GTA-2026-PADARIAMODELO-TERMO-012", revisao: 0, versaoEnviada: 1, enviadoEm: "", enviadoPor: "" },
    };
    const form = montarFormData(dadosDaPropostaIa({ ano: 2026, seq: 12, estado }, HOJE) as never);
    const servico = getService("proposta-ia")!;
    const r = servico.zodSchema.safeParse(form);
    expect(r.success).toBe(true);
    expect((servico.map(r.data).data as { referencia: string }).referencia).toBe("GTA-2026-PADARIAMODELO-TERMO-012");
  });

  it("excluir a conversa: só quem abriu ou administrador; em Aprovações, recusa; sem aprovação, sai com o rascunho e os arquivos, e o número não volta", async () => {
    const c = await conversaRedigida();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const { salvarOriginal } = await import("@/lib/proposta-ia/conversa/anexos");
    await salvarOriginal(c.id, "a1", "foto.png", "image/png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const pasta = path.join(process.cwd(), "data", "uploads", "propostas", c.id);
    expect(fs.existsSync(pasta)).toBe(true);
    const comDoc = (await getConversasStore().get(c.id))!;
    expect(comDoc.propostaId).toBeTruthy();

    const { excluirConversa, ExclusaoRecusada } = await import("@/lib/proposta-ia/conversa/exclusao");
    // Bruno não abriu a conversa e não é administrador.
    await expect(excluirConversa(c.id, BRUNO)).rejects.toMatchObject({ status: 403 });
    // Em Aprovações (pelo botão de Propostas, sem passar pela conversa): recusa para todos.
    const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
    const orc = await getOrcamentoStore().create({
      cliente: "Padaria Modelo", fonte: "interno", estacao: "em_revisao", serviceKey: "proposta-ia", propostaId: comDoc.propostaId, descricao: "", comentarios: [], historico: [], anexos: [], criadoPor: ANA.email,
    } as Parameters<ReturnType<typeof getOrcamentoStore>["create"]>[0]);
    await expect(excluirConversa(c.id, ANA)).rejects.toBeInstanceOf(ExclusaoRecusada);
    await expect(excluirConversa(c.id, ANA)).rejects.toThrow(/Aprovações/);
    await getOrcamentoStore().remove(orc.id);

    await excluirConversa(c.id, ANA);
    expect(await getConversasStore().get(c.id)).toBeNull();
    expect(await getConversasStore().mensagens(c.id)).toEqual([]);
    expect(await getPropostaStore().get(comDoc.propostaId!)).toBeNull();
    expect(fs.existsSync(pasta)).toBe(false);
    const depois = await getConversasStore().criar({ criadoPor: ANA.email, criadoPorNome: ANA.name, agora: AGORA });
    expect(depois.seq).toBeGreaterThan(c.seq);
  });

  it("excluir em Propostas: o documento de uma conversa recusa; o rascunho do configurador solta a conversa, que pode seguir", async () => {
    h.usuario = ANA;
    const { DELETE } = await import("@/app/api/propostas/[id]/route");
    const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const redigida = await conversaRedigida();
    const doc = (await getConversasStore().get(redigida.id))!.propostaId!;
    const recusa = await DELETE(new Request("http://x", { method: "DELETE" }), ctx(doc));
    expect(recusa.status).toBe(409);
    expect((await recusa.json()).error).toContain("Exclua pela conversa");

    const c = await novaConversa();
    const { cliente } = clienteCom([ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }), texto("Anotado.")]);
    await rodarTurno(c.id, cliente, "SPDA para a Padaria Modelo.");
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "preparar_configurador", { campos: {} }), acao: "confirmar", me: ANA });
    const rascunho = r.destino!.split("=")[1];
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), ctx(rascunho))).status).toBe(200);
    const solta = (await getConversasStore().get(c.id))!;
    expect(solta.propostaId).toBeUndefined();
    expect(solta.estado.configurador).toBeUndefined();
    expect((await getConversasStore().mensagens(c.id)).at(-1)!.texto).toContain("excluiu em Propostas o rascunho do configurador");
  });

  it("depois do envio o configurador não abre (nem por cartão antigo); excluída a aprovação, abre no lugar, sem duplicar a proposta", async () => {
    const c = await novaConversa();
    const spda = { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" };
    const um = clienteCom([ferramenta("registrar_dados", spda), texto("Anotado.")]);
    await rodarTurno(c.id, um.cliente, "SPDA para a Padaria Modelo, R$ 3.500,00.");
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const antigo = await cartaoDe(c.id, "preparar_configurador", { campos: {} });
    await resolverCartao({ conversaId: c.id, cartaoId: antigo, acao: "cancelar", me: ANA });
    const dois = clienteCom([ferramenta("atualizar_documento", { ...DOC, titulo: "PROPOSTA TÉCNICA E COMERCIAL — SPDA" }), texto("Pronto.")]);
    await rodarTurno(c.id, dois.cliente, "Redija aqui.");
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });

    // Em Aprovações: a ferramenta recusa e explica.
    const tres = clienteCom([ferramenta("preparar_configurador", { campos: {} }), texto("Não dá.")]);
    await rodarTurno(c.id, tres.cliente, "Quero usar o gerador.");
    expect(JSON.stringify(tres.pedidos[1].messages.at(-1))).toContain("Aprovações");
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const enviada = (await getConversasStore().get(c.id))!;
    const propostaId = enviada.propostaId!;

    // Excluída a aprovação, o configurador abre com a MESMA proposta (mesmo registro, mesmo número).
    const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
    await getOrcamentoStore().remove(enviada.estado.envio!.orcamentoId);
    const r = await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "preparar_configurador", { campos: {} }), acao: "confirmar", me: ANA });
    expect(r.destino).toBe(`/nova/spda?proposta=${propostaId}`);
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const p = (await getPropostaStore().get(propostaId))!;
    expect(p.serviceKey).toBe("spda");
    expect(p.dados.referenciaSeq).toBe(c.seq);
    const mesmoNumero = (await getPropostaStore().list()).filter((x) => x.referencia.endsWith(`-${String(c.seq).padStart(3, "0")}`) && x.referencia.startsWith(`GTA-${c.ano}-`));
    expect(mesmoNumero).toHaveLength(1);
    // O formulário do documento da conversa não fica: Aprovações o leria como o do configurador.
    expect(p.formGerado).toBeUndefined();
    expect(p.status).toBe("rascunho");
    const depois = (await getConversasStore().get(c.id))!;
    expect(depois.estado.envio).toBeUndefined();
    // Já no configurador: a ferramenta não oferece de novo e diz como voltar a redigir aqui.
    const quatro = clienteCom([ferramenta("preparar_configurador", { campos: {} }), texto("Já está lá.")]);
    await rodarTurno(c.id, quatro.cliente, "Abra o gerador de novo.");
    expect(JSON.stringify(quatro.pedidos[1].messages.at(-1))).toContain("precisa ser excluído em Propostas");

    // Excluído o rascunho do configurador em Propostas: o documento já redigido volta a ser a proposta da conversa, com o mesmo número.
    h.usuario = ANA;
    const { DELETE } = await import("@/app/api/propostas/[id]/route");
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: propostaId }) })).status).toBe(200);
    const devolta = (await getConversasStore().get(c.id))!;
    expect(devolta.estado.configurador).toBeUndefined();
    expect(devolta.estado.envio).toBeUndefined();
    expect(devolta.propostaId).toBeTruthy();
    const doc = (await getPropostaStore().get(devolta.propostaId!))!;
    expect(doc.serviceKey).toBe("proposta-ia");
    expect(doc.dados).toMatchObject({ referenciaSeq: c.seq, referenciaAno: c.ano });
    expect((await getConversasStore().mensagens(c.id)).at(-1)!.texto).toContain("a partir do documento já redigido");
  });

  it("rascunho do configurador com o envio anterior ainda em Aprovações (estado de antes desta regra): não se exclui; sem a aprovação, a proposta com IA de antes volta", async () => {
    h.usuario = ANA;
    const c = await conversaRedigida();
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const enviada = (await getConversasStore().get(c.id))!;
    const propostaIa = enviada.propostaId!;
    // O código de antes deixava trocar para o configurador depois do envio: a conversa passava a apontar para o rascunho.
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const rascunho = await getPropostaStore().create({ serviceKey: "spda", cliente: "Padaria Modelo", referencia: "", status: "rascunho", manual: false, dados: { clienteNome: "Padaria Modelo" }, criadoPor: ANA.email });
    await getConversasStore().salvarEstado(c.id, { ...enviada.estado, configurador: { chave: "spda", situacao: "aceito", propostaId: rascunho.id } }, rascunho.id);
    const { DELETE } = await import("@/app/api/propostas/[id]/route");
    const recusa = await DELETE(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: rascunho.id }) });
    expect(recusa.status).toBe(409);
    const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
    expect((await recusa.json()).error).toContain((await getOrcamentoStore().get(enviada.estado.envio!.orcamentoId))!.referencia);
    expect(await getPropostaStore().get(rascunho.id)).toBeTruthy();

    await getOrcamentoStore().remove(enviada.estado.envio!.orcamentoId);
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: rascunho.id }) })).status).toBe(200);
    const depois = (await getConversasStore().get(c.id))!;
    expect(depois.propostaId).toBe(propostaIa);
    // O envio era do documento da conversa: fica, e o reenvio sai com a mesma referência.
    expect(depois.estado.envio?.referencia).toBe(enviada.estado.envio!.referencia);
    const mesmaReferencia = (await getPropostaStore().list()).filter((x) => x.referencia === enviada.estado.envio!.referencia);
    expect(mesmaReferencia).toHaveLength(1);
  });

  it("no configurador, com a aprovação criada pelo botão de Propostas: a conversa sabe que está em Aprovações", async () => {
    h.usuario = ANA;
    const c = await novaConversa();
    const um = clienteCom([ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }), texto("Anotado.")]);
    await rodarTurno(c.id, um.cliente, "SPDA para a Padaria Modelo.");
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const r = await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "preparar_configurador", { campos: {} }), acao: "confirmar", me: ANA });
    const { getPropostaStore } = await import("@/lib/propostas/store");
    const rascunho = (await getPropostaStore().get(r.destino!.split("=")[1]))!;
    const { criarOrcamentoDaProposta } = await import("@/lib/orcamentos/da-proposta");
    const { orcamento } = await criarOrcamentoDaProposta(rascunho, ANA);
    const dois = clienteCom([texto("Está em Aprovações.")]);
    await rodarTurno(c.id, dois.cliente, "Onde está a proposta?");
    const sistema = dois.pedidos[0].system.map((x: { text: string }) => x.text).join("\n");
    expect(sistema).toContain("montada no configurador (spda) e está em Aprovações");
    expect(sistema).not.toContain("antes é preciso excluir o rascunho do configurador em Propostas");
    const { DELETE } = await import("@/app/api/propostas/[id]/route");
    const recusa = await DELETE(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: rascunho.id }) });
    expect(recusa.status).toBe(409);
    expect((await recusa.json()).error).toContain(orcamento.referencia);
  });

  it("aprovação excluída sem passar pelo configurador: a conversa envia de novo, com a mesma referência", async () => {
    const c = await conversaRedigida();
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const primeira = (await getConversasStore().get(c.id))!.estado.envio!;
    const { getOrcamentoStore } = await import("@/lib/orcamentos/store");
    await getOrcamentoStore().remove(primeira.orcamentoId);
    // Editado o texto, a ferramenta aponta para o envio de novo, não para a revisão.
    const edita = clienteCom([ferramenta("atualizar_documento", { ...DOC, prazoExecucao: "15 dias" }), texto("Ajustado.")]);
    await rodarTurno(c.id, edita.cliente, "Mude o prazo para 15 dias.");
    const resultadoDaEdicao = JSON.stringify(edita.pedidos[1].messages.at(-1));
    expect(resultadoDaEdicao).toContain("ofereça enviar_para_aprovacao");
    expect(resultadoDaEdicao).not.toContain("enviar_nova_revisao");
    expect(edita.pedidos[0].system.map((x: { text: string }) => x.text).join("\n")).toContain("mas a aprovação foi excluída");
    // A revisão nova não serve (não há aprovação); o envio, sim.
    const rev = clienteCom([ferramenta("enviar_nova_revisao", { resumo: "Prazo." }), texto("Não dá.")]);
    await rodarTurno(c.id, rev.cliente, "Mande a revisão.");
    expect(JSON.stringify(rev.pedidos[1].messages.at(-1))).toContain("use enviar_para_aprovacao");
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });
    const segunda = (await getConversasStore().get(c.id))!.estado.envio!;
    expect(segunda.orcamentoId).not.toBe(primeira.orcamentoId);
    expect(segunda.referencia).toBe(primeira.referencia);
    expect((await getOrcamentoStore().get(segunda.orcamentoId))!.estacao).toBe("em_revisao");
  });

  it("no configurador e em Aprovações: o cartão antigo leva de volta ao configurador, a ferramenta explica e o rascunho não se exclui", async () => {
    h.usuario = ANA;
    const c = await novaConversa();
    const um = clienteCom([ferramenta("registrar_dados", { ...DADOS, tipoServico: "SPDA e gerenciamento de risco" }), texto("Anotado.")]);
    await rodarTurno(c.id, um.cliente, "SPDA para a Padaria Modelo.");
    const { resolverCartao } = await import("@/lib/proposta-ia/conversa/acoes");
    const cartaoAntigo = await cartaoDe(c.id, "preparar_configurador", { campos: {} });
    const outro = await cartaoDe(c.id, "preparar_configurador", { campos: {} });
    const r = await resolverCartao({ conversaId: c.id, cartaoId: cartaoAntigo, acao: "confirmar", me: ANA });
    const rascunho = r.destino!.split("=")[1];
    // Gerado no configurador e enviado pela conversa.
    const { POST } = await import("@/app/api/gerar/route");
    const formData = {
      clienteNome: "Padaria Modelo", cidadeUf: "Goiânia/GO", referenciaSeq: 1, dataEmissao: "2026-12-19", validadeDias: 20, formaPagamento: "A combinar",
      titulo: "PROPOSTA TÉCNICA E COMERCIAL — SPDA", objeto: "Projeto de SPDA.", prazoExecucao: "20 dias", itens: [{ descricao: "Projeto", valor: "2.000,00" }], observacoes: [],
    };
    expect((await POST(new Request("http://x/api/gerar", { method: "POST", body: JSON.stringify({ serviceKey: "spda", formData, propostaId: rascunho }) }))).status).toBe(200);
    await resolverCartao({ conversaId: c.id, cartaoId: await cartaoDe(c.id, "enviar_para_aprovacao"), acao: "confirmar", me: ANA });
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    expect((await getConversasStore().get(c.id))!.estado).toMatchObject({ configurador: { situacao: "aceito" }, envio: { revisao: 0 } });

    // Outro cartão do mesmo configurador: leva de volta, sem recusa.
    const de = await resolverCartao({ conversaId: c.id, cartaoId: outro, acao: "confirmar", me: ANA });
    expect(de.destino).toBe(`/nova/spda?proposta=${rascunho}`);
    expect((await getConversasStore().get(c.id))!.estado.envio).toBeTruthy();
    const tres = clienteCom([ferramenta("preparar_configurador", { campos: {} }), texto("Ok.")]);
    await rodarTurno(c.id, tres.cliente, "Quero voltar ao gerador.");
    expect(JSON.stringify(tres.pedidos[1].messages.at(-1))).toContain("montada no configurador e está em Aprovações");
    expect(tres.pedidos[0].system.map((x: { text: string }) => x.text).join("\n")).toContain("a revisão nova segue pela aprovação");
    const { DELETE } = await import("@/app/api/propostas/[id]/route");
    expect((await DELETE(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: rascunho }) })).status).toBe(409);
  });

  it("arquivo que chega depois da exclusão: o registro e o arquivo que sobraram saem", async () => {
    const c = await novaConversa();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const { excluirConversa, limparRestosDaConversa } = await import("@/lib/proposta-ia/conversa/exclusao");
    await excluirConversa(c.id, ANA);
    const { salvarOriginal, registrarAnexo } = await import("@/lib/proposta-ia/conversa/anexos");
    const bytes = Buffer.from("conteúdo do memorial", "utf8");
    const onde = await salvarOriginal(c.id, "b1", "memorial.txt", "text/plain", bytes);
    const anexo = await registrarAnexo({ conversaId: c.id, id: "b1", nome: "memorial.txt", bytes, onde, quem: { email: ANA.email, nome: ANA.name } });
    expect(await getConversasStore().anexo(anexo.id)).toBeTruthy();
    await limparRestosDaConversa(c.id);
    expect(await getConversasStore().anexo(anexo.id)).toBeNull();
    expect(fs.existsSync(path.join(process.cwd(), "data", "uploads", "propostas", c.id))).toBe(false);
  });
});
