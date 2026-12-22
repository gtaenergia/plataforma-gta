import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { MAX_CONVERSAS, tituloDaConversa, type MensagemGuardada } from "@/lib/assistente/conversas";

/**
 * As conversas guardadas do assistente (pedido do dono, 15/12/2026): cada uma
 * fica na conta de quem a teve, só essa pessoa a vê, e ficam as 50 mais
 * recentes.
 */

// Com a máquina ocupada (a bateria toda rodando), passa dos 5 s padrão.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const h = vi.hoisted(() => ({ usuario: { id: "u1", email: "ana@gta.com", name: "Ana", role: "member" } as { id: string; email: string; name: string; role: string } | null }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.usuario }));

const ANA = { id: "u1", email: "ana@gta.com", name: "Ana", role: "member" };
const BRUNO = { id: "u2", email: "bruno@gta.com", name: "Bruno", role: "admin" };
const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";

const conversa = (pergunta: string, resposta = "Resposta."): MensagemGuardada[] => [
  { papel: "usuario", texto: pergunta },
  { papel: "assistente", texto: resposta },
];

let cwdOriginal: string;
let tmp: string;
beforeAll(() => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assistente-conversas-"));
  process.chdir(tmp);
});
afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});
afterEach(() => {
  vi.useRealTimers();
  h.usuario = ANA;
});

describe("tituloDaConversa", () => {
  it("é a primeira pergunta, numa linha, encurtada", () => {
    expect(tituloDaConversa(conversa("  Quais tarefas\n estão  atrasadas?  "))).toBe("Quais tarefas estão atrasadas?");
    const longa = "a".repeat(200);
    expect(tituloDaConversa(conversa(longa))).toHaveLength(80);
    expect(tituloDaConversa(conversa(longa)).endsWith("…")).toBe(true);
    expect(tituloDaConversa([{ papel: "assistente", texto: "Olá" }])).toBe("Conversa sem título");
  });
});

describe("conversas-store (JSON)", () => {
  it("guarda, lista da mais recente para a mais antiga, abre e exclui — só as da própria pessoa", async () => {
    const { getConversasStore } = await import("@/lib/assistente/conversas-store");
    const store = getConversasStore();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-15T10:00:00Z"));
    await store.salvar("ana@gta.com", ID1, "Primeira", conversa("Primeira"));
    vi.setSystemTime(new Date("2026-12-15T11:00:00Z"));
    await store.salvar("ANA@gta.com ", ID2, "Segunda", conversa("Segunda"));

    expect((await store.listar("ana@gta.com")).map((c) => [c.titulo, c.mensagens])).toEqual([["Segunda", 2], ["Primeira", 2]]);
    expect(await store.listar("bruno@gta.com")).toEqual([]);
    expect(await store.obter("bruno@gta.com", ID1)).toBeNull();
    // O id de outra pessoa não é sobrescrito.
    expect(await store.salvar("bruno@gta.com", ID1, "Invasão", conversa("Invasão"))).toBeNull();
    expect((await store.obter("ana@gta.com", ID1))?.titulo).toBe("Primeira");

    // Sem mudança nas mensagens, a conversa não sobe na lista.
    vi.setSystemTime(new Date("2026-12-15T12:00:00Z"));
    await store.salvar("ana@gta.com", ID1, "Primeira", conversa("Primeira"));
    expect((await store.listar("ana@gta.com"))[0].id).toBe(ID2);
    // Com mudança, sobe.
    await store.salvar("ana@gta.com", ID1, "Primeira", [...conversa("Primeira"), { papel: "usuario", texto: "E mais?" }]);
    expect((await store.listar("ana@gta.com"))[0]).toMatchObject({ id: ID1, mensagens: 3, atualizadoEm: "2026-12-15T12:00:00.000Z" });

    expect(await store.excluir("bruno@gta.com", ID1)).toBe(false);
    expect(await store.excluir("ana@gta.com", ID1)).toBe(true);
    expect((await store.listar("ana@gta.com")).map((c) => c.id)).toEqual([ID2]);

    await store.excluirDaPessoa("ana@gta.com");
    expect(await store.listar("ana@gta.com")).toEqual([]);
  });

  it(`fica com as ${MAX_CONVERSAS} mais recentes de cada pessoa`, async () => {
    const { getConversasStore } = await import("@/lib/assistente/conversas-store");
    const store = getConversasStore();
    vi.useFakeTimers({ toFake: ["Date"] });
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    for (let n = 1; n <= MAX_CONVERSAS + 2; n++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 1, 0, n)));
      await store.salvar("carla@gta.com", id(n), `Conversa ${n}`, conversa(`Conversa ${n}`));
    }
    await store.salvar("dani@gta.com", id(999), "Da Dani", conversa("Da Dani"));
    const daCarla = await store.listar("carla@gta.com");
    expect(daCarla).toHaveLength(MAX_CONVERSAS);
    expect(daCarla[0].titulo).toBe(`Conversa ${MAX_CONVERSAS + 2}`);
    expect(daCarla.some((c) => c.titulo === "Conversa 1" || c.titulo === "Conversa 2")).toBe(false);
    expect(await store.listar("dani@gta.com")).toHaveLength(1);
  });
});

describe("rotas /api/assistente/conversas", () => {
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const put = (corpo: unknown) => new Request("http://x", { method: "PUT", body: JSON.stringify(corpo), headers: { "Content-Type": "application/json" } });

  it("guarda pela tela, lista e abre só para a dona; outra pessoa recebe 404", async () => {
    const rota = await import("@/app/api/assistente/conversas/[id]/route");
    const lista = await import("@/app/api/assistente/conversas/route");
    h.usuario = ANA;

    const res = await rota.PUT(
      put({
        mensagens: [
          { papel: "usuario", texto: "Crie uma tarefa de vistoria" },
          {
            papel: "assistente",
            texto: "",
            cartoes: [
              { tipo: "tarefa", chave: "c1", titulo: "Vistoria", linhas: [{ rotulo: "Cliente", valor: "Escola" }], dados: { titulo: "Vistoria" }, estado: "criando", link: "javascript:alert(1)" },
              { tipo: "tarefa", chave: "c2", titulo: "Laudo", linhas: [], dados: {}, estado: "criada", link: "/tarefas/abc-123" },
              { tipo: "contato", chave: "c3", titulo: "Joana", linhas: [], dados: { nome: "Joana" }, estado: "criada", link: "/crm/clientes/cli-9" },
              { tipo: "contato", chave: "c4", titulo: "Marcos", linhas: [], dados: { nome: "Marcos" }, estado: "criada", link: "/crm/contatos" },
              { tipo: "fornecedor", chave: "c5", titulo: "Cabos Brasil", linhas: [], dados: { nome: "Cabos Brasil" }, estado: "criada", link: "/fornecedores" },
            ],
          },
        ],
      }),
      ctx(ID1),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).conversa.titulo).toBe("Crie uma tarefa de vistoria");

    const aberta = (await (await rota.GET(new Request("http://x"), ctx(ID1))).json()).conversa;
    const [c1, c2, c3, c4] = aberta.mensagens[1].cartoes;
    expect(c3).toMatchObject({ tipo: "contato", link: "/crm/clientes/cli-9" });
    expect(c4).toMatchObject({ tipo: "contato", link: "/crm/contatos" });
    expect(aberta.mensagens[1].cartoes[4]).toMatchObject({ tipo: "fornecedor", link: "/fornecedores" });
    // "Criando…" volta a esperar o clique; link que não é de tarefa não é guardado.
    expect(c1).toMatchObject({ estado: "pendente" });
    expect(c1.link).toBeUndefined();
    expect(c2).toMatchObject({ estado: "criada", link: "/tarefas/abc-123" });

    expect((await (await lista.GET()).json()).conversas.map((c: { id: string }) => c.id)).toContain(ID1);

    h.usuario = BRUNO; // nem o administrador vê a conversa de outra pessoa
    expect((await rota.GET(new Request("http://x"), ctx(ID1))).status).toBe(404);
    expect((await rota.PUT(put({ mensagens: conversa("Minha agora") }), ctx(ID1))).status).toBe(404);
    expect((await rota.DELETE(new Request("http://x"), ctx(ID1))).status).toBe(404);
    expect((await (await lista.GET()).json()).conversas).toEqual([]);

    h.usuario = ANA;
    expect((await rota.DELETE(new Request("http://x"), ctx(ID1))).status).toBe(200);
    expect((await rota.GET(new Request("http://x"), ctx(ID1))).status).toBe(404);
  });

  it("recusa id que não é uuid, corpo inválido e quem não está logado", async () => {
    const rota = await import("@/app/api/assistente/conversas/[id]/route");
    expect((await rota.GET(new Request("http://x"), ctx("../../etc"))).status).toBe(404);
    expect((await rota.PUT(put({ mensagens: [] }), ctx(ID2))).status).toBe(400);
    expect((await rota.PUT(put({ mensagens: [{ papel: "sistema", texto: "x" }] }), ctx(ID2))).status).toBe(400);
    expect((await rota.PUT(put({ mensagens: [{ papel: "usuario", texto: "   " }] }), ctx(ID2))).status).toBe(400);
    expect((await rota.PUT(new Request("http://x", { method: "PUT", body: "{" }), ctx(ID2))).status).toBe(400);
    h.usuario = null;
    expect((await rota.GET(new Request("http://x"), ctx(ID2))).status).toBe(401);
  });
});
