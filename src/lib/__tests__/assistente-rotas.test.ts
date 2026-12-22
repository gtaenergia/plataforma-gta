import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITE_POR_HORA, MAX_MENSAGENS, MODELO } from "@/lib/assistente/config";

/**
 * O assistente pela ROTA de verdade (stores num diretório temporário; fingidas
 * só a sessão e a API da Anthropic): quem pode perguntar, o que sai no fluxo da
 * resposta, o que fica registrado e o que a pessoa lê quando a API falha.
 */

type Quem = { id: string; email: string; name: string; role: string; verEquipe?: boolean };
const PAULO: Quem = { id: "u-paulo", email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const ADMIN: Quem = { id: "u-admin", email: "admin@gta.com", name: "Rafael", role: "admin" };

let usuarioAtual: Quem | null = PAULO;
vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));
vi.mock("@/lib/rbac/resolve", () => ({
  temPermissao: async (u: Quem) => u.role === "admin" || u.verEquipe === true,
  permissoesDoUsuario: async () => new Set<string>(),
}));

/** O que a API "responde" a cada pedido: um texto, ou um erro a lançar. */
let proximas: (string | Error)[] = [];
const pedidos: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
const USO = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 };
vi.mock("@/lib/assistente/cliente", () => ({
  criarCliente: () => ({
    beta: {
      messages: {
        stream: (params: unknown) => {
          pedidos.push(JSON.parse(JSON.stringify(params)));
          const r = proximas.shift() ?? "Resposta.";
          if (r instanceof Error) throw r;
          return {
            async *[Symbol.asyncIterator]() {
              for (const text of r.match(/.{1,8}/gs) ?? []) yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } };
            },
            finalMessage: async () => ({ id: "m", type: "message", role: "assistant", model: MODELO, stop_reason: "end_turn", usage: USO, content: [{ type: "text", text: r }] }),
          };
        },
      },
    },
  }),
}));

let rota: typeof import("@/app/api/assistente/route");
let cwdOriginal: string;
let tmp: string;

const pedido = (corpo: unknown) =>
  new Request("http://localhost/api/assistente", { method: "POST", body: typeof corpo === "string" ? corpo : JSON.stringify(corpo) });
const pergunta = (texto = "Quais tarefas estão atrasadas?") => pedido({ mensagens: [{ papel: "usuario", texto }] });
/** O fluxo da resposta, evento por evento. */
async function eventos(res: Response): Promise<Record<string, unknown>[]> {
  return (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
async function como<T>(quem: Quem | null, fn: () => Promise<T>): Promise<T> {
  const antes = usuarioAtual;
  usuarioAtual = quem;
  try {
    return await fn();
  } finally {
    usuarioAtual = antes;
  }
}
const erroDaApi = (status: number, tipo: string, mensagem: string) =>
  Anthropic.APIError.generate(status, { type: "error", error: { type: tipo, message: mensagem } }, mensagem, new Headers());

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assistente-rotas-"));
  process.chdir(tmp);
  rota = await import("@/app/api/assistente/route");
});

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "chave-de-teste";
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  proximas = [];
  pedidos.length = 0;
});

afterAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Assistente — rota", () => {
  it("sem sessão, nada; sem a chave da API, o assistente está desligado e nenhum pedido sai", async () => {
    expect((await como(null, () => rota.GET())).status).toBe(401);
    expect((await como(null, () => rota.POST(pergunta()))).status).toBe(401);

    delete process.env.ANTHROPIC_API_KEY;
    expect(await (await rota.GET()).json()).toEqual({ habilitado: false });
    const res = await rota.POST(pergunta());
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("O assistente ainda não foi configurado.");
    expect(pedidos).toHaveLength(0);
  });

  it("a resposta sai aos pedaços, um evento por linha, e termina com \"fim\" — sem os números de consumo", async () => {
    proximas = ["Há 2 tarefas atrasadas."];
    const res = await rota.POST(pergunta());
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const evs = await eventos(res);
    expect(evs.filter((e) => e.tipo === "texto").map((e) => e.texto).join("")).toBe("Há 2 tarefas atrasadas.");
    expect(evs.filter((e) => e.tipo === "texto").length).toBeGreaterThan(1);
    expect(evs[evs.length - 1]).toEqual({ tipo: "fim" });
    // Quem pergunta vai para o modelo pelo nome; o e-mail fica na plataforma.
    expect(pedidos[0].system[1].text).toContain("Paulo Souza");
    expect(JSON.stringify(pedidos[0].system)).not.toContain("paulo@gta.com");
  });

  it("recusa o corpo que não é uma conversa terminada em pergunta, e a pergunta longa demais", async () => {
    expect((await rota.POST(pedido("{"))).status).toBe(400);
    for (const corpo of [
      {},
      { mensagens: [] },
      { mensagens: [{ papel: "sistema", texto: "x" }] },
      { mensagens: [{ papel: "usuario", texto: "   " }] },
      { mensagens: [{ papel: "usuario", texto: "Oi" }, { papel: "assistente", texto: "Olá." }] },
      { mensagens: [{ papel: "usuario", texto: "a".repeat(4001) }] },
    ]) {
      expect((await rota.POST(pedido(corpo))).status).toBe(422);
    }
    expect(pedidos).toHaveLength(0);
  });

  it("só as últimas mensagens vão ao modelo, e a janela começa numa pergunta", async () => {
    const mensagens = Array.from({ length: 61 }, (_, i) => ({ papel: i % 2 === 0 ? "usuario" : "assistente", texto: `mensagem ${i}` }));
    await (await rota.POST(pedido({ mensagens }))).text();
    const enviadas = pedidos[0].messages as { role: string; content: string }[];
    expect(enviadas.length).toBeLessThanOrEqual(MAX_MENSAGENS);
    expect(enviadas[0].role).toBe("user");
    expect(enviadas[enviadas.length - 1]).toEqual({ role: "user", content: "mensagem 60" });
  });

  it("o administrador vê a estimativa de uso do mês; os demais, só que está ligado", async () => {
    expect(await (await rota.GET()).json()).toEqual({ habilitado: true });
    const visto = await (await como(ADMIN, () => rota.GET())).json();
    // Duas perguntas respondidas até aqui (1.000 de entrada, 200 de saída e 4.000 lidos do cache, cada uma).
    expect(visto).toEqual({ habilitado: true, uso: { perguntas: 2, custoEstimadoUsd: 0.01 } });
  });

  it("erro da API vira uma frase para a pessoa; o detalhe técnico só o administrador recebe", async () => {
    const lida = async (quem: Quem, erro: Error) => {
      proximas = [erro];
      const evs = await eventos(await como(quem, () => rota.POST(pergunta())));
      expect(evs.map((e) => e.tipo)).toEqual(["erro"]);
      return evs[0].mensagem as string;
    };
    const chave = erroDaApi(401, "authentication_error", "invalid x-api-key");
    expect(await lida(PAULO, chave)).toBe("O assistente está sem acesso ao serviço: a chave da API foi recusada. Avise um administrador.");
    expect(await lida(ADMIN, chave)).toMatch(/Avise um administrador\. Detalhe para o administrador: .*invalid x-api-key/);

    expect(await lida(PAULO, erroDaApi(402, "billing_error", "credit balance too low"))).toBe(
      "Os créditos do assistente acabaram neste mês. Ele volta quando os créditos forem renovados.",
    );
    expect(await lida(PAULO, erroDaApi(429, "rate_limit_error", "rate limited"))).toMatch(/limite de uso do serviço/);
    expect(await lida(PAULO, erroDaApi(529, "overloaded_error", "overloaded"))).toMatch(/indisponível no momento/);
    expect(await lida(PAULO, erroDaApi(400, "invalid_request_error", "detalhe interno"))).toBe("O assistente não conseguiu processar o pedido.");
    expect(await lida(PAULO, new Anthropic.APIConnectionError({ message: "falha de rede" }))).toMatch(/Não foi possível falar com o serviço/);
    // Erro que não é da API não vaza a mensagem interna.
    expect(await lida(ADMIN, new Anthropic.APIError(undefined, undefined, "segredo interno", undefined))).not.toBe("");
  });

  it("perguntas ao mesmo tempo não passam do limite, e a recusada não gasta a cota", async () => {
    const LIA: Quem = { id: "u-lia", email: "lia@gta.com", name: "Lia Prado", role: "member" };
    const { getUsoStore } = await import("@/lib/assistente/uso-store");
    const uso = getUsoStore();
    const usadas = () => uso.contarDesde(LIA.email, new Date(Date.now() - 3_600_000).toISOString());
    for (let i = 0; i < LIMITE_POR_HORA - 1; i++) await uso.iniciar(LIA.email);

    const antes = pedidos.length;
    const respostas = await como(LIA, () => Promise.all(Array.from({ length: 8 }, () => rota.POST(pergunta()))));
    const aceitas = respostas.filter((r) => r.status === 200);
    await Promise.all(aceitas.map(eventos));
    expect(aceitas.length).toBeLessThanOrEqual(1);
    expect(respostas.filter((r) => r.status === 429)).toHaveLength(8 - aceitas.length);
    expect(pedidos.length - antes).toBe(aceitas.length);
    expect(await usadas()).toBe(LIMITE_POR_HORA - 1 + aceitas.length);
  });

  it("limite de perguntas por pessoa, por hora: a seguinte é recusada sem chamar o modelo", async () => {
    const TIAGO: Quem = { id: "u-tiago", email: "tiago@gta.com", name: "Tiago Mendes", role: "member" };
    for (let i = 0; i < LIMITE_POR_HORA; i++) {
      const res = await como(TIAGO, () => rota.POST(pergunta()));
      expect(res.status).toBe(200);
      // Lida até o fim: a resposta corre depois do status, e o pedido ao modelo dela tem de entrar antes da conta abaixo.
      await eventos(res);
    }
    const antes = pedidos.length;
    const res = await como(TIAGO, () => rota.POST(pergunta()));
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe(`Você atingiu o limite de ${LIMITE_POR_HORA} perguntas por hora. Tente de novo mais tarde.`);
    expect(pedidos).toHaveLength(antes);
    // O limite é de cada pessoa: os outros continuam perguntando.
    expect((await como(ADMIN, () => rota.POST(pergunta()))).status).toBe(200);
  });
});
