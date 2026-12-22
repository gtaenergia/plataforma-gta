import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { APARELHO_COOKIE, SESSION_COOKIE, signSession } from "@/lib/auth";
import { FALHAS_LIVRES, FALHAS_LIVRES_EMAIL, FALHAS_LIVRES_IP } from "@/lib/login/limite";
import { JsonLoginLimiteStore } from "@/lib/login/store";
import { hashPassword } from "@/lib/users/password";
import type { User } from "@/lib/users/types";

/**
 * O login de ponta a ponta: rota, freio, sessão e o que a senha provisória
 * alcança. Cada caso é uma tentativa reproduzida em 22/12/2026.
 */

const h = vi.hoisted(() => ({
  jar: new Map<string, string>(),
  usuario: null as User | null,
  store: null as unknown,
  alertas: [] as string[],
  avisosDesligados: [] as string[],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (h.jar.has(n) ? { name: n, value: h.jar.get(n)! } : undefined),
    set: (n: string, v: string) => void h.jar.set(n, v),
    delete: (n: string) => void h.jar.delete(n),
  }),
}));
vi.mock("@/lib/users/store", () => ({
  users: async () => ({
    getByEmail: async (e: string) => (h.usuario && h.usuario.email === e.trim().toLowerCase() ? h.usuario : null),
    getById: async (id: string) => (h.usuario?.id === id ? h.usuario : null),
    list: async () => (h.usuario ? [h.usuario] : []),
    setPassword: async (_id: string, passwordHash: string, mustChangePassword: boolean) => (h.usuario = { ...h.usuario!, passwordHash, mustChangePassword }),
  }),
}));
vi.mock("@/lib/login/store", async (original) => ({
  ...(await original<typeof import("@/lib/login/store")>()),
  getLoginLimiteStore: () => h.store,
}));
vi.mock("@/lib/push/store", () => ({ desligarAvisosDe: async (email: string) => void h.avisosDesligados.push(email) }));
vi.mock("@/lib/financeiro/auditoria", () => ({ auditar: async () => undefined, auditarSemFalhar: async () => undefined }));
vi.mock("@/lib/financeiro/alertas", () => ({ alertarSocios: async (titulo: string) => void h.alertas.push(titulo) }));

const SENHA = "senha-certa-123";
const HASH = hashPassword(SENHA);
const pessoa = (extra: Partial<User> = {}): User => ({
  id: "u1",
  email: "ana@teste.test",
  name: "Ana Fictícia",
  passwordHash: HASH,
  role: "member",
  mustChangePassword: false,
  active: true,
  criadoEm: "2026-01-01T00:00:00.000Z",
  atualizadoEm: "2026-01-01T00:00:00.000Z",
  ...extra,
});

const post = (url: string, corpo: unknown, cabecalhos: Record<string, string> = {}) =>
  new Request(`https://plataforma.test${url}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-forwarded-for": "203.0.113.9", ...cabecalhos },
    body: typeof corpo === "string" ? corpo : JSON.stringify(corpo),
  });

async function login(corpo: unknown, ip?: string) {
  const { POST } = await import("@/app/api/login/route");
  return POST(post("/api/login", corpo, ip ? { "x-forwarded-for": ip } : {}));
}
async function abrirFinanceiro(senha: string) {
  const { POST } = await import("@/app/api/financeiro/cadeado/route");
  return POST(post("/api/financeiro/cadeado", { senha }));
}
/** O valor de um cookie que a resposta mandou gravar. */
const gravado = (r: Response, nome: string) =>
  r.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${nome}=`))
    ?.slice(nome.length + 1)
    .split(";")[0];
async function trocar(corpo: unknown) {
  const { POST } = await import("@/app/api/conta/senha/route");
  return POST(post("/api/conta/senha", corpo));
}
const comSessao = async () => void h.jar.set(SESSION_COOKIE, await signSession(h.usuario!));

beforeEach(() => {
  h.jar.clear();
  h.alertas = [];
  h.usuario = pessoa();
  h.store = new JsonLoginLimiteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "login-")), "t.json"));
});

describe("POST /api/login", { timeout: 30_000 }, () => {
  it("entra com a senha certa e marca o aparelho", async () => {
    const r = await login({ email: "Ana@Teste.test", password: SENHA, lembrar: true });
    expect(r.status).toBe(200);
    const cookies = r.headers.getSetCookie();
    const sessao = cookies.find((c) => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(sessao).toMatch(/HttpOnly/i);
    expect(sessao).toMatch(/SameSite=lax/i);
    expect(cookies.find((c) => c.startsWith(`${APARELHO_COOKIE}=`))).toMatch(/Path=\/api\/login;.*HttpOnly/i);
  });

  it("recusa com 400 o que não é texto, e senha gigante, sem chegar ao hash", async () => {
    for (const corpo of [
      "null",
      "xx",
      "[]",
      { email: {}, password: "x" },
      { email: "a@b.c", password: { a: 1 } },
      { email: ["a"], password: ["x"] },
      { email: "a@b.c", password: "x".repeat(5000) },
      { email: "a".repeat(5000), password: "x" },
    ]) {
      expect((await login(corpo)).status, JSON.stringify(corpo).slice(0, 60)).toBe(400);
    }
  });

  it("numa rajada, nem a senha certa passa depois do limite", async () => {
    const r = await Promise.all(Array.from({ length: 15 }, (_, i) => login({ email: "ana@teste.test", password: `chute-${i}` })));
    expect(r.filter((x) => x.status === 401)).toHaveLength(FALHAS_LIVRES + 1);
    const certa = await login({ email: "ana@teste.test", password: SENHA });
    expect(certa.status).toBe(429);
    expect(Number(certa.headers.get("Retry-After"))).toBeGreaterThan(0);
  });

  it("quem acerta nunca gasta tentativa: nem a própria, nem a do IP do escritório", async () => {
    for (let i = 0; i < FALHAS_LIVRES_IP + 4; i++) expect((await login({ email: "ana@teste.test", password: SENHA })).status, `entrada ${i + 1}`).toBe(200);
  });

  it("com a conta sob ataque de muitos IPs, o aparelho de sempre entra e um novo espera", async () => {
    const conhecido = gravado(await login({ email: "ana@teste.test", password: SENHA }), APARELHO_COOKIE)!;
    for (let i = 0; i <= FALHAS_LIVRES_EMAIL; i++) await login({ email: "ana@teste.test", password: "errada" }, `198.51.100.${i}`);
    expect((await login({ email: "ana@teste.test", password: SENHA }, "192.0.2.1")).status).toBe(429);
    h.jar.set(APARELHO_COOKIE, conhecido);
    expect((await login({ email: "ana@teste.test", password: SENHA }, "192.0.2.1")).status).toBe(200);
  });

  it("a senha redefinida pelo administrador entra na hora, mesmo com a conta bloqueada", async () => {
    for (let i = 0; i <= FALHAS_LIVRES; i++) await login({ email: "ana@teste.test", password: "errada" });
    expect((await login({ email: "ana@teste.test", password: SENHA })).status).toBe(429);
    h.usuario = pessoa({ role: "admin" }); // aqui, quem redefine é a própria conta de teste
    await comSessao();
    const { POST } = await import("@/app/api/admin/usuarios/[id]/reset-senha/route");
    const r = await POST(post("/", {}), { params: Promise.resolve({ id: "u1" }) });
    expect(r.status).toBe(200);
    const nova = (await r.json()).senhaProvisoria;
    expect((await login({ email: "ana@teste.test", password: nova })).status).toBe(200);
  });

  it("a recusa por excesso é igual para conta que existe e que não existe", async () => {
    const textos = [];
    for (const email of ["ana@teste.test", "ninguem@teste.test"]) {
      h.store = new JsonLoginLimiteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "login-")), "t.json"));
      for (let i = 0; i <= FALHAS_LIVRES; i++) await login({ email, password: "errada" });
      const r = await login({ email, password: "errada" });
      expect(r.status).toBe(429);
      textos.push((await r.json()).error.replace(/\d+/, "N"));
    }
    expect(textos[0]).toBe(textos[1]);
  });
});

describe("POST /api/conta/senha", { timeout: 30_000 }, () => {
  it("não deixa adivinhar a senha atual, e avisa os sócios quando a conta vê o Financeiro", async () => {
    h.usuario = pessoa({ financeiro: true });
    await comSessao();
    const st = [];
    for (let i = 0; i < 8; i++) st.push((await trocar({ senhaAtual: `chute-${i}`, novaSenha: "outra-senha-456" })).status);
    expect(st).toEqual([400, 400, 400, 400, 400, 429, 429, 429]);
    expect(h.alertas).toHaveLength(1);
  });

  it("soma com o cadeado do Financeiro: são duas portas para a mesma senha", async () => {
    for (const sexta of ["troca", "cadeado"]) {
      h.store = new JsonLoginLimiteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "login-")), "t.json"));
      h.usuario = pessoa({ financeiro: true });
      await comSessao();
      for (let i = 0; i < 3; i++) expect((await trocar({ senhaAtual: `a-${i}`, novaSenha: "outra-senha-456" })).status).toBe(400);
      for (let i = 0; i < 2; i++) expect((await abrirFinanceiro(`b-${i}`)).status).toBe(401);
      const r = sexta === "troca" ? await trocar({ senhaAtual: SENHA, novaSenha: "outra-senha-456" }) : await abrirFinanceiro(SENHA);
      expect(r.status, sexta).toBe(429);
    }
  });

  it("troca com a senha atual certa e desliga os avisos dos aparelhos", async () => {
    h.avisosDesligados.length = 0;
    await comSessao();
    expect((await trocar({ senhaAtual: SENHA, novaSenha: "outra-senha-456" })).status).toBe(200);
    expect(h.avisosDesligados).toEqual(["ana@teste.test"]);
  });

  it("não aceita repetir a senha (a provisória continuaria valendo)", async () => {
    h.usuario = pessoa({ mustChangePassword: true });
    await comSessao();
    expect((await trocar({ novaSenha: SENHA })).status).toBe(400);
    expect((await trocar({ novaSenha: "outra-senha-456" })).status).toBe(200);
  });
});

describe("senha provisória", () => {
  it("só serve para definir a nova: para o resto, é como não ter entrado", async () => {
    const { getCurrentUser, usuarioDaSessao } = await import("@/lib/session");
    h.usuario = pessoa({ mustChangePassword: true });
    await comSessao();
    expect(await getCurrentUser()).toBeNull();
    expect((await usuarioDaSessao())?.id).toBe("u1");
    h.usuario = pessoa();
    expect((await getCurrentUser())?.id).toBe("u1");
  });
});

describe("middleware: origem da requisição", () => {
  const chamar = async (p: string, method: string, cab: Record<string, string>) => {
    const { middleware } = await import("@/middleware");
    return middleware(new NextRequest(`https://plataforma.test${p}`, { method, headers: { host: "plataforma.test", ...cab } }));
  };

  it("outro site não faz login nem dispara ação aqui", async () => {
    for (const p of ["/api/login", "/api/logout", "/api/admin/usuarios", "/api/orcamentos/1/transicao"]) {
      const casos: Record<string, string>[] = [{ "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }, { origin: "https://site-falso.test" }];
      for (const cab of casos) {
        expect((await chamar(p, "POST", cab)).status, `${p} ${JSON.stringify(cab)}`).toBe(403);
      }
    }
  });

  it("a própria plataforma, o cron e a integração continuam passando", async () => {
    expect((await chamar("/api/login", "POST", { "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect((await chamar("/api/login", "POST", { origin: "https://plataforma.test" })).status).toBe(200);
    expect((await chamar("/api/integracoes/proposta", "POST", { origin: "https://claude.ai" })).status).toBe(200);
    expect((await chamar("/api/cron/crm-lembretes", "POST", {})).status).toBe(200);
    // Link recebido por mensagem é navegação comum: abre normalmente.
    expect((await chamar("/login", "GET", { "sec-fetch-site": "cross-site" })).status).toBe(200);
  });
});

describe("middleware: renovação da sessão", () => {
  it("uma sessão copiada é sempre o mesmo aparelho, por mais que se repita o pedido", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-22T08:00:00Z"));
      const cookie = `${SESSION_COOKIE}=${await signSession(pessoa())}`;
      vi.setSystemTime(new Date("2026-12-22T15:00:00Z")); // passou da metade das 12 h: renova
      const { middleware } = await import("@/middleware");
      const { lerAparelho } = await import("@/lib/auth");
      const ids = [];
      for (let i = 0; i < 3; i++) {
        const r = await middleware(new NextRequest("https://plataforma.test/tarefas", { headers: { host: "plataforma.test", cookie } }));
        ids.push(await lerAparelho(gravado(r, APARELHO_COOKIE), "ana@teste.test"));
      }
      expect(ids[0]).toBeTruthy();
      expect(new Set(ids).size).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("middleware: política de conteúdo", () => {
  const abrir = async (p: string, cookie?: string) => {
    const { middleware } = await import("@/middleware");
    return middleware(new NextRequest(`https://plataforma.test${p}`, { headers: { host: "plataforma.test", ...(cookie ? { cookie } : {}) } }));
  };
  const politica = (r: Response) => r.headers.get("content-security-policy") ?? "";

  it("toda página, inclusive o login, só roda script com o nonce daquela resposta", async () => {
    const sessao = `${SESSION_COOKIE}=${await signSession(pessoa())}`;
    const [a, b, c] = [await abrir("/login"), await abrir("/login"), await abrir("/tarefas", sessao)];
    const nonces = [a, b, c].map((r) => politica(r).match(/script-src 'self' 'nonce-([^']+)' 'strict-dynamic'/)?.[1]);
    expect(new Set(nonces).size).toBe(3);
    expect(nonces.every(Boolean)).toBe(true);
    for (const r of [a, b, c]) {
      expect(politica(r)).not.toContain("unsafe-inline");
      // O mesmo nonce vai na requisição: é de lá que o Next o tira para carimbar os scripts.
      expect(r.headers.get("x-middleware-request-content-security-policy")).toBe(politica(r));
    }
  });

  it("cabeçalho mandado por quem chama não escolhe o nonce", async () => {
    const { middleware } = await import("@/middleware");
    const r = middleware(new NextRequest("https://plataforma.test/login", { headers: { host: "plataforma.test", "x-nonce": "escolhido", "content-security-policy": "script-src 'nonce-escolhido'" } }));
    const res = await r;
    expect(res.headers.get("x-middleware-request-x-nonce")).not.toBe("escolhido");
    expect(res.headers.get("x-middleware-request-content-security-policy")).not.toContain("escolhido");
  });

  it("a API não leva a política de página", async () => {
    expect(politica(await abrir("/api/login"))).toBe("");
  });
});
