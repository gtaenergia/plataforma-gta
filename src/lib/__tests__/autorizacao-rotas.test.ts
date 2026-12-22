import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/lib/users/types";

/**
 * Rotas que davam mais do que a tela: preço de mão de obra (entregava o custo),
 * cargos (davam a si mesmos outras permissões) e o papel dos sócios.
 */

const h = vi.hoisted(() => ({
  me: null as Partial<User> | null,
  todos: [] as User[],
  permissoes: [] as string[],
  auditoria: [] as string[],
  alertas: [] as string[],
  avisosDesligados: [] as string[],
  avisosApagados: [] as string[],
  ordem: [] as string[],
}));

vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.me }));
vi.mock("@/lib/cargos/store", () => ({
  cargos: async () => ({
    get: async () => ({ id: "c1", nome: "Cargo", permissoes: h.permissoes }),
    list: async () => [],
    create: async (d: object) => d,
    update: async (_id: string, d: { permissoes?: string[] }) => ((h.permissoes = d.permissoes ?? h.permissoes), { id: "c1" }),
    remove: async () => true,
  }),
}));
vi.mock("@/lib/settings/store", () => ({ getSettingsStore: () => ({ get: async () => null, set: async () => undefined }) }));
vi.mock("@/lib/users/store", () => ({
  users: async () => ({
    list: async () => h.todos,
    getById: async (id: string) => h.todos.find((u) => u.id === id) ?? null,
    update: async (id: string, p: Partial<User>) => {
      h.todos = h.todos.map((u) => (u.id === id ? { ...u, ...p } : u));
      return h.todos.find((u) => u.id === id)!;
    },
    setPassword: async (id: string) => h.todos.find((u) => u.id === id) ?? null,
    remove: async (id: string) => ((h.todos = h.todos.filter((u) => u.id !== id)), true),
  }),
}));
vi.mock("@/lib/push/store", () => ({
  desligarAvisosDe: async (e: string) => void (h.avisosDesligados.push(e), h.ordem.push("desligar")),
  apagarAvisosDe: async (e: string) => void h.avisosApagados.push(e),
}));
vi.mock("@/lib/login/store", () => ({ getLoginLimiteStore: () => ({ limparDaConta: async () => undefined }) }));
vi.mock("@/lib/financeiro/auditoria", () => {
  const anotar = async (_me: unknown, _req: unknown, r: { acao: string }) => void h.auditoria.push(r.acao);
  return { auditar: anotar, auditarSemFalhar: anotar };
});
vi.mock("@/lib/financeiro/alertas", () => ({ alertarSocios: async (t: string) => void (h.alertas.push(t), h.ordem.push("alertar")) }));
vi.mock("@/lib/assistente/conversas-store", () => ({ getConversasStore: () => ({ excluirDaPessoa: async () => undefined }) }));

const u = (id: string, extra: Partial<User> = {}) =>
  ({ id, email: `${id}@teste.test`, name: id, role: "member", active: true, passwordHash: "x", mustChangePassword: false, criadoEm: "", atualizadoEm: "", ...extra }) as User;
const json = (corpo: unknown, method = "POST") => new Request("https://plataforma.test/", { method, body: JSON.stringify(corpo) });

beforeEach(() => {
  h.permissoes = [];
  h.auditoria.length = 0;
  h.alertas.length = 0;
  h.avisosDesligados.length = 0;
  h.avisosApagados.length = 0;
  h.ordem.length = 0;
  h.todos = [u("socio", { role: "admin", financeiro: true }), u("socio2", { role: "admin", financeiro: true }), u("ti", { role: "admin" }), u("ana")];
});

describe("preço de mão de obra", () => {
  it("sem financeiro.ver não responde nada: o preço de uma hora entrega o custo", async () => {
    const { POST } = await import("@/app/api/mao-de-obra/preco/route");
    h.me = { ...u("ana"), cargoId: "c1" };
    const corpo = { linhas: [], imposto: 0, margem: 0 };
    expect((await POST(json(corpo))).status).toBe(403);
    h.permissoes = ["financeiro.ver"];
    expect((await POST(json(corpo))).status).toBe(200);
  });
});

describe("cargos", () => {
  it("quem não é administrador não edita cargo, nem com a permissão de cargos", async () => {
    const lista = await import("@/app/api/admin/cargos/route");
    const um = await import("@/app/api/admin/cargos/[id]/route");
    const ctx = { params: Promise.resolve({ id: "c1" }) };
    h.me = { ...u("ana"), cargoId: "c1" };
    h.permissoes = ["cargos.administrar"];
    expect((await um.PATCH(json({ permissoes: ["financeiro.ver"] }, "PATCH"), ctx)).status).toBe(403);
    expect((await um.DELETE(json({}, "DELETE").clone(), ctx)).status).toBe(403);
    expect((await lista.POST(json({ nome: "X", permissoes: ["financeiro.ver"] }))).status).toBe(403);
    expect((await lista.GET()).status).toBe(403);
    expect(h.permissoes).toEqual(["cargos.administrar"]);
    h.me = u("ti", { role: "admin" });
    expect((await um.PATCH(json({ permissoes: ["financeiro.ver"] }, "PATCH"), ctx)).status).toBe(200);
  });
});

describe("papel de quem tem acesso ao Financeiro", () => {
  const editar = async (id: string, corpo: unknown) => {
    const { PATCH } = await import("@/app/api/admin/usuarios/[id]/route");
    return PATCH(json(corpo, "PATCH"), { params: Promise.resolve({ id }) });
  };

  it("administrador sem acesso não rebaixa sócio, e a tentativa fica registrada", async () => {
    h.me = u("ti", { role: "admin" });
    expect((await editar("socio", { role: "member" })).status).toBe(403);
    expect(h.todos[0].role).toBe("admin");
    expect(h.auditoria).toEqual(["acesso.negado"]);
  });

  it("um sócio pode, com registro e aviso aos demais", async () => {
    h.me = h.todos[0];
    expect((await editar("socio2", { role: "member" })).status).toBe(200);
    expect(h.auditoria).toEqual(["acesso.rebaixado"]);
    expect(h.alertas).toEqual(["Financeiro: administração retirada"]);
  });

  it("o resto da edição segue livre; desativar desliga os avisos", async () => {
    h.me = u("ti", { role: "admin" });
    expect((await editar("socio", { name: "Outro nome" })).status).toBe(200);
    expect((await editar("ana", { role: "admin" })).status).toBe(200);
    expect(h.auditoria).toEqual([]);
    expect((await editar("ana", { active: false })).status).toBe(200);
    expect(h.avisosDesligados).toEqual(["ana@teste.test"]);
  });

  it("o alerta sai antes de desligar os aparelhos: o alvo é quem mais precisa recebê-lo", async () => {
    const { POST } = await import("@/app/api/admin/usuarios/[id]/reset-senha/route");
    h.me = h.todos[0];
    expect((await POST(json({}), { params: Promise.resolve({ id: "socio2" }) })).status).toBe(200);
    expect(h.ordem).toEqual(["alertar", "desligar"]);
    h.ordem.length = 0;
    expect((await editar("socio2", { active: false })).status).toBe(200);
    expect(h.ordem).toEqual(["alertar", "desligar"]);
    expect(h.avisosDesligados).toEqual(["socio2@teste.test", "socio2@teste.test"]);
  });

  it("excluir a conta apaga os aparelhos dela", async () => {
    const { DELETE } = await import("@/app/api/admin/usuarios/[id]/route");
    h.me = u("ti", { role: "admin" });
    expect((await DELETE(json({}, "DELETE"), { params: Promise.resolve({ id: "ana" }) })).status).toBe(200);
    expect(h.avisosApagados).toEqual(["ana@teste.test"]);
  });
});
