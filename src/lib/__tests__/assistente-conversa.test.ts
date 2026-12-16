import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ClienteDoAssistente } from "@/lib/assistente/cliente";
import { MAX_RODADAS, MODELO } from "@/lib/assistente/config";
import { RESPOSTA_CORTADA, RESPOSTA_RECUSADA, RESPOSTA_SEM_FIM, responder, type Evento } from "@/lib/assistente/conversa";
import { INSTRUCOES } from "@/lib/assistente/prompt";

/**
 * O laço da conversa com um cliente da API de mentira: o que vai no pedido, o
 * que acontece com cada jeito de a resposta terminar, e que as consultas rodam
 * com a permissão de quem pergunta. Os stores são os de verdade, num diretório
 * temporário.
 */

const PAULO = { email: "paulo@gta.com", nome: "Paulo Souza", admin: false, podeVerEquipe: false, verFinanceiro: false };
const AGORA = new Date("2026-10-08T15:00:00.000Z");
const USO = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

type Mensagem = { content: unknown[]; stop_reason?: string; usage?: Record<string, unknown> };

/** Uma resposta da API: os pedaços de texto do fluxo e a mensagem final. */
function fluxo(mensagem: Mensagem, pedacos: string[] = []) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const text of pedacos) yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } };
    },
    finalMessage: async () => ({ id: "msg_1", type: "message", role: "assistant", model: MODELO, stop_reason: "end_turn", usage: USO, ...mensagem }),
  };
}
const texto = (t: string) => fluxo({ content: [{ type: "text", text: t }] }, [t]);
const consulta = (name: string, input: unknown, id = "toolu_1") =>
  fluxo({ stop_reason: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id, name, input }] });

function clienteCom(respostas: (ReturnType<typeof fluxo> | Error)[]) {
  const pedidos: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  const stream = vi.fn((params: unknown) => {
    // Cópia: o laço continua acrescentando à mesma lista de mensagens.
    pedidos.push(JSON.parse(JSON.stringify(params)));
    const r = respostas.shift();
    if (!r) throw new Error("o teste não previu este pedido");
    if (r instanceof Error) throw r;
    return r;
  });
  return { cliente: { beta: { messages: { stream } } } as unknown as ClienteDoAssistente, pedidos };
}

async function rodar(cliente: ClienteDoAssistente, pergunta = "Quais tarefas estão atrasadas?", quem = PAULO) {
  const eventos: Evento[] = [];
  for await (const e of responder([{ papel: "usuario", texto: pergunta }], quem, { cliente, agora: AGORA })) eventos.push(e);
  const escrito = eventos.reduce((s, e) => (e.tipo === "texto" ? s + e.texto : e.tipo === "descartar" ? s.slice(0, -e.caracteres) : s), "");
  return { eventos, escrito, fim: eventos[eventos.length - 1] as Extract<Evento, { tipo: "fim" }> };
}

let cwdOriginal: string;
let tmp: string;

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assistente-conversa-"));
  process.chdir(tmp);
  const { users } = await import("@/lib/users/store");
  await (await users()).create({ email: PAULO.email, name: PAULO.nome, passwordHash: "x", role: "member", comercial: false, mustChangePassword: false, active: true });
  const { getTaskStore } = await import("@/lib/tasks/store");
  await getTaskStore().create({
    titulo: "Memorial descritivo da subestação", descricao: "", cliente: "Escola Horizonte", categoria: "Projetos", tipoDemanda: "", demandante: "operacional",
    responsavel: PAULO.email, status: "andamento", prioridade: "alta", prazo: "", prazoComercial: "", prazoOperacional: "2026-10-01", horaComercial: "",
    horaOperacional: "", estimativaMin: 0, negociacaoId: "", serviceKey: "", criadoPor: PAULO.email,
  });
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("responder", () => {
  it("o pedido leva o modelo, o cache nas instruções, as ferramentas e nenhuma escolha forçada", async () => {
    const { cliente, pedidos } = clienteCom([texto("Olá.")]);
    const { escrito, fim } = await rodar(cliente, "Bom dia");
    expect(escrito).toBe("Olá.");
    expect(fim).toEqual({ tipo: "fim", rodadas: 1, uso: { entrada: 100, saida: 20, cacheLeitura: 0, cacheEscrita: 0 } });

    const p = pedidos[0];
    expect(p.model).toBe("claude-sonnet-5-5");
    expect(p.thinking).toEqual({ type: "adaptive" });
    expect(p.output_config).toEqual({ effort: "low" });
    expect(p.fallbacks).toBe("default");
    expect(p.betas).toEqual(["server-side-fallback-2026-07-01"]);
    // Este modelo recusa `tool_choice` forçado e parâmetros de amostragem: nenhum vai no pedido.
    for (const proibido of ["tool_choice", "temperature", "top_p", "top_k"]) expect(p).not.toHaveProperty(proibido);

    // O prefixo fixo (instruções) com ponto de cache; a data e quem pergunta só depois dele.
    expect(p.system[0]).toEqual({ type: "text", text: INSTRUCOES, cache_control: { type: "ephemeral" } });
    expect(p.system[1].text).toContain("Hoje é quinta-feira, 08/10/2026");
    expect(p.system[1].text).toContain("Paulo Souza");
    expect(p.system[1].text).toContain("não vê custo, fator nem margem");
    expect(p.system[1]).not.toHaveProperty("cache_control");
    expect(INSTRUCOES).not.toMatch(/2026|Paulo/);

    expect(p.tools.map((t: { name: string }) => t.name)).toEqual([
      "consultar_tarefas", "consultar_tarefa", "consultar_expediente", "consultar_negociacoes", "consultar_tarefas_do_crm", "consultar_clientes",
      "consultar_contatos", "consultar_propostas", "consultar_aprovacoes", "consultar_equipe", "consultar_fornecedores", "consultar_precos_de_materiais",
      "consultar_conhecimento",
      "criar_tarefa",
      "criar_contato",
      "criar_fornecedor",
    ]);
    expect(p.tools.every((t: { eager_input_streaming?: boolean }) => t.eager_input_streaming === true)).toBe(true);
    expect(p.messages).toEqual([{ role: "user", content: "Bom dia" }]);
  });

  it("consulta pedida → executada → o turno volta inteiro, com o resultado numa mensagem só", async () => {
    const { cliente, pedidos } = clienteCom([consulta("consultar_tarefas", { situacao: "atrasadas" }), texto("Há 1 tarefa atrasada.")]);
    const { eventos, escrito, fim } = await rodar(cliente);

    expect(eventos.map((e) => e.tipo)).toEqual(["consulta", "texto", "fim"]);
    expect(eventos[0]).toEqual({ tipo: "consulta", rotulo: "Consultando as tarefas…" });
    expect(escrito).toBe("Há 1 tarefa atrasada.");
    expect(fim.rodadas).toBe(2);
    expect(fim.uso).toMatchObject({ entrada: 200, saida: 40 });

    const [, segundo] = pedidos;
    expect(segundo.messages).toHaveLength(3);
    // O bloco de raciocínio volta como veio, antes do pedido de consulta.
    expect(segundo.messages[1]).toEqual({
      role: "assistant",
      content: [{ type: "thinking", thinking: "", signature: "sig" }, { type: "tool_use", id: "toolu_1", name: "consultar_tarefas", input: { situacao: "atrasadas" } }],
    });
    const [resultado] = segundo.messages[2].content;
    expect(segundo.messages[2].role).toBe("user");
    expect(resultado).toMatchObject({ type: "tool_result", tool_use_id: "toolu_1" });
    expect(resultado.is_error).toBeUndefined();
    const dados = JSON.parse(resultado.content);
    expect(dados).toMatchObject({ total: 1, filtro: { situacao: "atrasadas", responsavel: "todos" } });
    expect(dados.tarefas[0]).toMatchObject({ titulo: "Memorial descritivo da subestação", responsavel: "Paulo Souza", atrasada: true, prazo_operacional: "01/10" });
    expect(dados.tarefas[0].link).toMatch(/^\/tarefas\/[0-9a-f-]{36}$/);
  });

  it("duas consultas na mesma rodada: os dois resultados voltam juntos, na ordem", async () => {
    const dupla = fluxo({
      stop_reason: "tool_use",
      content: [
        { type: "tool_use", id: "toolu_a", name: "consultar_tarefas", input: {} },
        { type: "tool_use", id: "toolu_b", name: "consultar_fornecedores", input: { busca: "cabos" } },
      ],
    });
    const { cliente, pedidos } = clienteCom([dupla, texto("Pronto.")]);
    const { eventos } = await rodar(cliente);
    expect(eventos.filter((e) => e.tipo === "consulta")).toEqual([
      { tipo: "consulta", rotulo: "Consultando as tarefas…" },
      { tipo: "consulta", rotulo: "Consultando os fornecedores…" },
    ]);
    expect(pedidos[1].messages[2].content.map((r: { tool_use_id: string }) => r.tool_use_id)).toEqual(["toolu_a", "toolu_b"]);
  });

  it("entrada inválida, ferramenta desconhecida e falta de permissão voltam ao modelo como erro — sem derrubar a conversa", async () => {
    const erroDe = async (name: string, input: unknown) => {
      const { cliente, pedidos } = clienteCom([consulta(name, input), texto("Entendi.")]);
      const { escrito } = await rodar(cliente);
      expect(escrito).toBe("Entendi.");
      const [r] = pedidos[1].messages[2].content;
      expect(r.is_error).toBe(true);
      return r.content as string;
    };
    // O servidor não confere a entrada (eager_input_streaming): quem confere é a plataforma.
    const invalida = JSON.parse(await erroDe("consultar_tarefas", { situacao: "qualquer", limite: 9999 }));
    expect(invalida.INVALID_JSON).toBe('{"situacao":"qualquer","limite":9999}');
    expect(invalida.problemas.join(" ")).toMatch(/situacao/);

    expect(await erroDe("apagar_tudo", {})).toMatch(/Não existe a ferramenta "apagar_tudo".*consultar_tarefas/);
    // Paulo não acompanha a equipe: as metas dos outros não saem, nem pedindo "todos".
    expect(await erroDe("consultar_expediente", { pessoa: "todos" })).toMatch(/^Sem permissão/);
    expect(await erroDe("consultar_tarefas", { responsavel: "Fulano Inexistente" })).toMatch(/Não há ninguém chamado "Fulano Inexistente".*Paulo Souza/);
  });

  it("criar_tarefa: a tela recebe o cartão, o modelo lê que nada foi gravado, e nenhuma tarefa nasce", async () => {
    const { getTaskStore } = await import("@/lib/tasks/store");
    const antes = (await getTaskStore().list()).length;
    const { cliente, pedidos } = clienteCom([
      consulta("criar_tarefa", { titulo: "Revisar o memorial", prazo: "2026-10-09" }),
      texto("Preparei a tarefa: confira e clique em Criar tarefa."),
    ]);
    const { eventos, escrito } = await rodar(cliente, "Crie uma tarefa para eu revisar o memorial até sexta");
    expect(eventos.map((e) => e.tipo)).toEqual(["consulta", "cartao", "texto", "fim"]);
    expect(eventos[0]).toEqual({ tipo: "consulta", rotulo: "Preparando a tarefa…" });
    const { cartao } = eventos[1] as Extract<Evento, { tipo: "cartao" }>;
    expect(cartao).toMatchObject({ tipo: "tarefa", titulo: "Revisar o memorial", dados: { responsavel: PAULO.email, prazoOperacional: "2026-10-09" } });
    expect(escrito).toBe("Preparei a tarefa: confira e clique em Criar tarefa.");

    const [r] = pedidos[1].messages[2].content;
    expect(r.is_error).toBeUndefined();
    // O modelo não recebe o cartão em JSON: recebe o aviso, com todas as letras, de que a tarefa ainda não existe.
    expect(r.content).toMatch(/^O cartão da tarefa "Revisar o memorial" está na tela.*AINDA NÃO EXISTE/);
    expect((await getTaskStore().list()).length).toBe(antes);
  });

  it("o nome da ferramenta com a caixa trocada é aceito", async () => {
    const { cliente, pedidos } = clienteCom([consulta("Consultar_Tarefas", {}), texto("Ok.")]);
    await rodar(cliente);
    expect(pedidos[1].messages[2].content[0].is_error).toBeUndefined();
  });

  it("recusa do modelo: o que já tinha sido escrito sai, e nenhuma consulta da rodada roda", async () => {
    const recusa = fluxo(
      { stop_reason: "refusal", content: [{ type: "text", text: "Vou ver" }, { type: "tool_use", id: "toolu_x", name: "consultar_tarefas", input: {} }] },
      ["Vou ", "ver"],
    );
    const { cliente, pedidos } = clienteCom([recusa]);
    const { eventos, escrito } = await rodar(cliente);
    expect(escrito).toBe(RESPOSTA_RECUSADA);
    expect(eventos).toContainEqual({ tipo: "descartar", caracteres: 7 });
    expect(pedidos).toHaveLength(1);
  });

  it("resposta cortada pelo teto de tokens: avisa, e a consulta pela metade não roda", async () => {
    const cortada = fluxo({ stop_reason: "max_tokens", content: [{ type: "text", text: "Lista:" }, { type: "tool_use", id: "t", name: "consultar_tarefas", input: {} }] }, ["Lista:"]);
    const { cliente, pedidos } = clienteCom([cortada]);
    const { escrito } = await rodar(cliente);
    expect(escrito).toBe(`Lista:${RESPOSTA_CORTADA}`);
    expect(pedidos).toHaveLength(1);
  });

  it("para no teto de rodadas em vez de consultar para sempre", async () => {
    const { cliente, pedidos } = clienteCom(Array.from({ length: MAX_RODADAS + 3 }, (_, i) => consulta("consultar_tarefas", {}, `toolu_${i}`)));
    const { escrito, fim } = await rodar(cliente);
    expect(pedidos).toHaveLength(MAX_RODADAS);
    expect(escrito).toBe(RESPOSTA_SEM_FIM);
    expect(fim.rodadas).toBe(MAX_RODADAS);
  });

  it("troca de modelo no meio: só valem as consultas de quem respondeu, e do que veio antes só o texto volta", async () => {
    const trocada = fluxo({
      stop_reason: "tool_use",
      usage: { ...USO, iterations: [{ type: "message", ...USO }, { type: "fallback_message", ...USO, input_tokens: 300 }] },
      content: [
        { type: "thinking", thinking: "", signature: "antes" },
        { type: "text", text: "Vou consultar." },
        { type: "tool_use", id: "toolu_recusado", name: "consultar_clientes", input: { busca: "x" } },
        { type: "fallback", from: { model: MODELO }, to: { model: "claude-sonnet-5" } },
        { type: "tool_use", id: "toolu_valido", name: "consultar_tarefas", input: {} },
      ],
    });
    const { cliente, pedidos } = clienteCom([trocada, texto("Feito.")]);
    const { eventos, fim } = await rodar(cliente);
    expect(eventos.filter((e) => e.tipo === "consulta")).toEqual([{ tipo: "consulta", rotulo: "Consultando as tarefas…" }]);
    expect(pedidos[1].messages[1].content.map((b: { type: string }) => b.type)).toEqual(["text", "fallback", "tool_use"]);
    expect(pedidos[1].messages[2].content.map((r: { tool_use_id: string }) => r.tool_use_id)).toEqual(["toolu_valido"]);
    // A conta soma as duas tentativas da primeira chamada (100 + 300) e a segunda chamada (100).
    expect(fim.uso.entrada).toBe(500);
  });

  it("entrada ilegível no meio do fluxo: a rodada é refeita e o texto parcial sai da tela", async () => {
    const quebrado = {
      async *[Symbol.asyncIterator]() {
        yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Um mom" } };
        throw new SyntaxError("Unexpected end of JSON input");
      },
      finalMessage: async () => {
        throw new Error("não deveria chegar aqui");
      },
    } as unknown as ReturnType<typeof fluxo>;
    const { cliente, pedidos } = clienteCom([quebrado, texto("Resposta inteira.")]);
    const { eventos, escrito, fim } = await rodar(cliente);
    expect(eventos).toContainEqual({ tipo: "descartar", caracteres: 6 });
    expect(escrito).toBe("Resposta inteira.");
    expect(pedidos).toHaveLength(2);
    expect(pedidos[1].messages).toEqual(pedidos[0].messages);
    expect(fim.rodadas).toBe(1);
  });

  it("erro da API não é tentado de novo aqui: sobe para a rota", async () => {
    const semCredito = new Anthropic.APIError(402, { type: "error", error: { type: "billing_error", message: "sem crédito" } }, "sem crédito", new Headers());
    const { cliente, pedidos } = clienteCom([semCredito]);
    await expect(rodar(cliente)).rejects.toBe(semCredito);
    expect(pedidos).toHaveLength(1);
  });

  it("base de conhecimento: a lista vai num bloco com ponto de cache próprio, e o arquivo volta ao modelo como texto", async () => {
    const { getConhecimentoStore } = await import("@/lib/assistente/conhecimento-store");
    const store = getConhecimentoStore();
    const criado = await store.criar(
      { titulo: "Ligação nova", descricao: "Passo a passo do protocolo", conteudo: "# Ligação nova\n\nProtocolar no portal.", ativo: true },
      { email: "carla@gta.com", nome: "Carla Prado" },
    );
    if (typeof criado === "string") throw new Error(criado);
    try {
      const { cliente, pedidos } = clienteCom([consulta("consultar_conhecimento", { titulo: "Ligação nova" }), texto("Para uma ligação nova, protocolamos no portal...")]);
      await rodar(cliente, "Como faço uma ligação nova?");
      const p = pedidos[0];
      expect(p.system[0]).toEqual({ type: "text", text: INSTRUCOES, cache_control: { type: "ephemeral" } });
      expect(p.system[1].text).toContain('- "Ligação nova": Passo a passo do protocolo');
      expect(p.system[1].cache_control).toEqual({ type: "ephemeral" });
      expect(p.system[2].text).toContain("Hoje é");
      expect(p.system[2]).not.toHaveProperty("cache_control");
      // O conteúdo não vai nas instruções: só na consulta.
      expect(JSON.stringify(p.system)).not.toContain("Protocolar no portal");
      const resultado = pedidos[1].messages[2].content[0];
      expect(resultado.type).toBe("tool_result");
      expect(resultado.content).toContain("Protocolar no portal.");
      expect(resultado.content.startsWith("{")).toBe(false);
    } finally {
      await store.excluir(criado.id);
    }
    // Base vazia de novo: sem o bloco.
    const { cliente, pedidos } = clienteCom([texto("Olá.")]);
    await rodar(cliente, "Bom dia");
    expect(pedidos[0].system).toHaveLength(2);
  });

  it("só o texto do histórico vai à API, com os papéis certos", async () => {
    const { cliente, pedidos } = clienteCom([texto("Sim.")]);
    const eventos: Evento[] = [];
    const historico = [
      { papel: "usuario" as const, texto: "Quais tarefas estão atrasadas?" },
      { papel: "assistente" as const, texto: "Há 1 tarefa atrasada." },
      { papel: "usuario" as const, texto: "É minha?" },
    ];
    for await (const e of responder(historico, PAULO, { cliente, agora: AGORA })) eventos.push(e);
    expect(pedidos[0].messages).toEqual([
      { role: "user", content: "Quais tarefas estão atrasadas?" },
      { role: "assistant", content: "Há 1 tarefa atrasada." },
      { role: "user", content: "É minha?" },
    ]);
  });
});
