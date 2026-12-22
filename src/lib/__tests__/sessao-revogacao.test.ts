import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_COOKIE, passwordFingerprint, verifySession } from "@/lib/auth";
import { CADEADO_COOKIE } from "@/lib/financeiro/cadeado";
import { getAuditoriaStore } from "@/lib/financeiro/auditoria";
import { getNotificacaoStore } from "@/lib/notificacoes/store";
import { getPushStore } from "@/lib/push/store";
import { hashPassword } from "@/lib/users/password";
import { SQL_ENCERRAR_SESSOES, sqlDeAtualizacao, users } from "@/lib/users/store";
import type { User } from "@/lib/users/types";

/**
 * "Sair de todos os aparelhos": a cópia de um cookie deixa de valer sem trocar a
 * senha. Rotas, sessão, middleware, cadeado, alertas e armazenamento são os de
 * verdade, numa pasta temporária; só o navegador (os cookies) e a saída do push
 * para a rede são de mentira.
 */

type Navegador = Map<string, string>;

const h = vi.hoisted(() => ({
  aparelho: new Map<string, string>(),
  /** Os aparelhos para onde sairia um push. Os suspensos não recebem. */
  pushes: [] as string[],
  consultas: [] as { sql: string; valores: unknown[] }[],
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (h.aparelho.has(n) ? { name: n, value: h.aparelho.get(n)! } : undefined),
    set: (n: string, v: string) => void h.aparelho.set(n, v),
    delete: (n: string) => void h.aparelho.delete(n),
  }),
}));
vi.mock("web-push", () => ({
  default: { setVapidDetails: () => undefined, sendNotification: async (i: { endpoint: string }) => void h.pushes.push(i.endpoint.split("/").pop()!) },
}));
/** Só o teste do banco usa: guarda o que seria enviado ao Postgres. */
vi.mock("@vercel/postgres", () => ({
  createPool: () => {
    const query = async (sql: string, valores: unknown[] = []) => {
      h.consultas.push({ sql: sql.replace(/\s+/g, " ").trim(), valores });
      const linha = { id: "ana", email: "ana@teste.test", name: "Ana", password_hash: "x", role: "member", active: true, must_change_password: false, sessao_versao: 7, criado_em: 0, atualizado_em: 0 };
      return { rows: [linha], rowCount: 1 };
    };
    return { query, sql: (partes: TemplateStringsArray, ...valores: unknown[]) => query(partes.join("?"), valores) };
  },
}));

const SENHA = "senha-certa-123";
const HASH = hashPassword(SENHA);
const pessoa = (id: string, extra: Partial<User> = {}): User => ({
  id,
  email: `${id}@teste.test`,
  name: `${id} Fictícia`,
  passwordHash: HASH,
  role: "member",
  mustChangePassword: false,
  active: true,
  criadoEm: "2026-01-01T00:00:00.000Z",
  atualizadoEm: "2026-01-01T00:00:00.000Z",
  ...extra,
});

/** Zera os armazenamentos guardados na memória do processo. */
const esquecer = () => {
  for (const k of Object.keys(globalThis)) if (k.startsWith("__gta")) delete (globalThis as Record<string, unknown>)[k];
};
const arquivo = (nome: string) => path.join(process.cwd(), "data", nome);
const cadastrar = (...lista: User[]) => fs.writeFileSync(arquivo("users.json"), JSON.stringify(lista));
const noBanco = async (id: string) => (await (await users()).getById(id))!;

beforeEach(() => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "revogar-"));
  fs.mkdirSync(path.join(pasta, "data"));
  vi.spyOn(process, "cwd").mockReturnValue(pasta);
  vi.stubEnv("VAPID_PUBLIC_KEY", "publica");
  vi.stubEnv("VAPID_PRIVATE_KEY", "privada");
  esquecer();
  h.aparelho = new Map();
  h.pushes.length = 0;
  h.consultas.length = 0;
  cadastrar(pessoa("ana"), pessoa("bia", { financeiro: true, role: "admin" }), pessoa("caio", { financeiro: true }), pessoa("ti", { role: "admin" }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const post = (url: string, corpo: unknown = {}) =>
  new Request(`https://plataforma.test${url}`, { method: "POST", headers: { "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify(corpo) });

/** Faz o pedido a partir deste navegador e guarda nele os cookies da resposta. */
async function de(nav: Navegador, pedir: () => Promise<Response>): Promise<Response> {
  h.aparelho = nav;
  const r = await pedir();
  for (const c of r.headers.getSetCookie()) {
    const [nome, valor] = [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1).split(";")[0]];
    if (valor) nav.set(nome, valor);
    else nav.delete(nome);
  }
  return r;
}

async function entrar(id: string, nav: Navegador = new Map(), lembrar = true): Promise<Navegador> {
  const { POST } = await import("@/app/api/login/route");
  expect((await de(nav, () => POST(post("/api/login", { email: `${id}@teste.test`, password: SENHA, lembrar })))).status).toBe(200);
  return nav;
}
/** Quem a plataforma reconhece neste navegador, para mostrar ou mudar dados. */
async function quem(nav: Navegador): Promise<string | null> {
  const { getCurrentUser } = await import("@/lib/session");
  h.aparelho = nav;
  return (await getCurrentUser())?.id ?? null;
}
async function sairDeTodos(nav: Navegador) {
  const { POST } = await import("@/app/api/conta/encerrar-sessoes/route");
  return de(nav, () => POST(post("/api/conta/encerrar-sessoes")));
}
async function encerrarDe(nav: Navegador, id: string) {
  const { POST } = await import("@/app/api/admin/usuarios/[id]/encerrar-sessoes/route");
  return de(nav, () => POST(post(`/api/admin/usuarios/${id}/encerrar-sessoes`), { params: Promise.resolve({ id }) }));
}
/** Uma ida ao servidor passando pelo middleware, que é quem renova a sessão. */
async function navegar(nav: Navegador, url = "/tarefas", method = "GET") {
  const { middleware } = await import("@/middleware");
  const cookie = [...nav].map(([n, v]) => `${n}=${v}`).join("; ");
  return de(nav, () => middleware(new NextRequest(`https://plataforma.test${url}`, { method, headers: { host: "plataforma.test", cookie } })));
}
async function abrirCadeado(nav: Navegador) {
  const { POST } = await import("@/app/api/financeiro/cadeado/route");
  return de(nav, () => POST(post("/api/financeiro/cadeado", { senha: SENHA })));
}
/** O que a API do Financeiro responde: "aberto", ou o motivo da recusa. */
async function financeiro(nav: Navegador): Promise<unknown> {
  const { requireApiFinanceiro } = await import("@/lib/financeiro/acesso");
  h.aparelho = nav;
  const r = await requireApiFinanceiro(new Request("https://plataforma.test/api/financeiro/painel"));
  return "error" in r ? ((await r.error.json()).motivo ?? r.error.status) : "aberto";
}
const copiar = (nav: Navegador): Navegador => new Map(nav);
const relogio = (iso: string) => vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });

describe("sair de todos os aparelhos", { timeout: 30_000 }, () => {
  it("a cópia do cookie deixa de valer, e o aparelho em uso continua, com o mesmo prazo", async () => {
    const [notebook, celular] = [await entrar("ana"), await entrar("ana")];
    const copia = copiar(notebook);
    expect([await quem(notebook), await quem(celular), await quem(copia)]).toEqual(["ana", "ana", "ana"]);
    const antes = (await verifySession(notebook.get(SESSION_COOKIE)))!;

    expect((await sairDeTodos(notebook)).status).toBe(200);

    expect([await quem(notebook), await quem(celular), await quem(copia)]).toEqual(["ana", null, null]);
    expect((await verifySession(notebook.get(SESSION_COOKIE)))!.mx).toBe(antes.mx);
    expect((await noBanco("ana")).passwordHash).toBe(HASH);
    // Nem a página, nem a própria ação: a cópia não derruba quem ficou.
    const { usuarioDaSessao } = await import("@/lib/session");
    h.aparelho = copia;
    expect(await usuarioDaSessao()).toBeNull();
    expect((await sairDeTodos(copia)).status).toBe(401);
    expect(await quem(notebook)).toBe("ana");
  });

  it("o login seguinte volta a funcionar, e a ação vale quantas vezes for preciso", async () => {
    const notebook = await entrar("ana");
    await sairDeTodos(notebook);
    const celular = await entrar("ana");
    expect(await quem(celular)).toBe("ana");
    await sairDeTodos(notebook);
    expect([await quem(notebook), await quem(celular)]).toEqual(["ana", null]);
  });

  it("só mexe nas sessões da própria pessoa", async () => {
    const [ana, bia] = [await entrar("ana"), await entrar("bia")];
    await sairDeTodos(ana);
    expect(await quem(bia)).toBe("bia");
  });

  it("com a senha provisória, não há o que encerrar antes de definir a nova", async () => {
    cadastrar(pessoa("ana", { mustChangePassword: true }));
    expect((await sairDeTodos(await entrar("ana"))).status).toBe(401);
  });

  it("trocar a senha depois continua derrubando as outras sessões e mantendo a deste aparelho", async () => {
    const notebook = await entrar("ana");
    await sairDeTodos(notebook);
    const copia = copiar(notebook);
    const { POST } = await import("@/app/api/conta/senha/route");
    expect((await de(notebook, () => POST(post("/api/conta/senha", { senhaAtual: SENHA, novaSenha: "outra-senha-456" })))).status).toBe(200);
    expect([await quem(notebook), await quem(copia)]).toEqual(["ana", null]);
  });
});

describe("tokens emitidos antes da publicação", { timeout: 30_000 }, () => {
  const SEGREDO = process.env.AUTH_SECRET || "dev-secret-troque-em-producao";
  const token = (corpo: object, chave: string | Buffer) => {
    const b = Buffer.from(JSON.stringify(corpo)).toString("base64url");
    return `${b}.${createHmac("sha256", chave).update(b).digest("base64url")}`;
  };
  const agora = () => Math.floor(Date.now() / 1000);
  /** Os dois cookies como a versão anterior os gravava: sem a versão das sessões. */
  async function navegadorAntigo(id: string, restam = 12 * 3600): Promise<Navegador> {
    const email = `${id}@teste.test`;
    const pv = await passwordFingerprint(HASH);
    const chaveCadeado = createHash("sha256").update("gta-financeiro-cadeado:v1:").update(SEGREDO).digest();
    return new Map([
      [SESSION_COOKIE, token({ email, name: id, exp: agora() + restam, mx: agora() + 20 * 86400, pv }, SEGREDO)],
      [CADEADO_COOKIE, token({ e: email, pv, ini: agora() - 60, ult: agora() - 60 }, chaveCadeado)],
    ]);
  }

  it("seguem valendo, inclusive depois de renovados, e ninguém é desconectado", async () => {
    const antigo = await navegadorAntigo("bia", 3600); // menos da metade das 12 h: renova
    expect(await quem(antigo)).toBe("bia");
    expect(await financeiro(antigo)).toBe("aberto");
    const original = antigo.get(SESSION_COOKIE);
    await navegar(antigo);
    expect(antigo.get(SESSION_COOKIE)).not.toBe(original);
    expect(await quem(antigo)).toBe("bia");
    expect(await financeiro(antigo)).toBe("aberto");
  });

  it("caem com a ação, como os demais", async () => {
    const [antigo, notebook] = [await navegadorAntigo("bia"), await entrar("bia")];
    await sairDeTodos(notebook);
    expect(await quem(antigo)).toBeNull();
    await entrar("bia", antigo);
    expect(await financeiro(antigo)).toBe("sessoes-encerradas");
  });
});

describe("renovação da sessão", { timeout: 30_000 }, () => {
  it("não ressuscita uma sessão derrubada", async () => {
    relogio("2026-12-22T08:00:00Z");
    const notebook = await entrar("ana");
    const copia = copiar(notebook);
    relogio("2026-12-22T15:00:00Z"); // passou da metade das 12 h
    await sairDeTodos(notebook);

    const roubado = copia.get(SESSION_COOKIE);
    await navegar(copia);
    expect(copia.get(SESSION_COOKIE)).not.toBe(roubado); // o middleware, sem banco, renovou
    expect(await quem(copia)).toBeNull(); // e continua não valendo

    relogio("2026-12-22T23:00:00Z");
    await navegar(copia);
    await navegar(notebook);
    expect([await quem(copia), await quem(notebook)]).toEqual([null, "ana"]);
  });

  it("não disputa o cookie com a rota que emite a sessão nova", async () => {
    relogio("2026-12-22T08:00:00Z");
    const notebook = await entrar("ana");
    relogio("2026-12-22T15:00:00Z");
    for (const rota of ["/api/conta/encerrar-sessoes", "/api/conta/senha"]) {
      expect((await navegar(copiar(notebook), rota, "POST")).headers.getSetCookie(), rota).toEqual([]);
    }
    expect((await navegar(copiar(notebook), "/api/tarefas")).headers.getSetCookie().join()).toContain(SESSION_COOKIE);
  });

  it("a cópia derrubada não gasta as tentativas de senha do aparelho que ficou", async () => {
    const { APARELHO_COOKIE, lerAparelho } = await import("@/lib/auth");
    relogio("2026-12-22T08:00:00Z");
    const notebook = await entrar("ana");
    const copia = copiar(notebook);
    await sairDeTodos(notebook);
    relogio("2026-12-22T15:00:00Z");
    await navegar(notebook);
    await navegar(copia);
    const ids = await Promise.all([notebook, copia].map((n) => lerAparelho(n.get(APARELHO_COOKIE), "ana@teste.test")));
    expect(ids.every(Boolean)).toBe(true);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe("cadeado do Financeiro", { timeout: 30_000 }, () => {
  it("cai junto, em todos os aparelhos, e volta com a senha", async () => {
    const [notebook, celular] = [await entrar("bia"), await entrar("bia")];
    for (const nav of [notebook, celular]) expect((await abrirCadeado(nav)).status).toBe(200);
    expect([await financeiro(notebook), await financeiro(celular)]).toEqual(["aberto", "aberto"]);

    await sairDeTodos(notebook);

    expect(await financeiro(celular)).toBe(401);
    await entrar("bia", celular); // de novo na plataforma, com o cadeado antigo no navegador
    expect([await financeiro(notebook), await financeiro(celular)]).toEqual(["sessoes-encerradas", "sessoes-encerradas"]);
    expect((await abrirCadeado(notebook)).status).toBe(200);
    expect(await financeiro(notebook)).toBe("aberto");
  });
});

describe("avisos no celular, auditoria e alerta", { timeout: 30_000 }, () => {
  const inscrever = (id: string, aparelho: string) =>
    getPushStore().salvar({ endpoint: `https://fcm.googleapis.com/fcm/send/${aparelho}`, p256dh: "x", auth: "y", aparelho, email: `${id}@teste.test` });
  const ativos = (id: string) => getPushStore().contarPara(`${id}@teste.test`);
  async function retomar(nav: Navegador, aparelho: string) {
    const { PATCH } = await import("@/app/api/push/route");
    const corpo = JSON.stringify({ endpoint: `https://fcm.googleapis.com/fcm/send/${aparelho}`, pausar: false });
    return de(nav, () => PATCH(new Request("https://plataforma.test/api/push", { method: "PATCH", body: corpo })));
  }

  it("ficam suspensos nos aparelhos derrubados e voltam no login seguinte", async () => {
    const [notebook, celular] = [await entrar("ana"), await entrar("ana")];
    await inscrever("ana", "notebook");
    await inscrever("ana", "celular");
    await sairDeTodos(notebook);
    expect(await ativos("ana")).toBe(0);
    expect((await retomar(celular, "celular")).status).toBe(401);
    expect(await (await retomar(notebook, "notebook")).json()).toEqual({ ligado: true });
    await entrar("ana", celular);
    expect(await (await retomar(celular, "celular")).json()).toEqual({ ligado: true });
    // Sem acesso ao Financeiro, nada a registrar nem a alertar.
    expect(h.pushes).toEqual([]);
    expect(await getAuditoriaStore().listar(10)).toEqual([]);
  });

  it("para quem tem acesso ao Financeiro, registra e alerta os sócios ANTES de suspender", async () => {
    await inscrever("bia", "celular-da-bia");
    await inscrever("caio", "celular-do-caio");
    await sairDeTodos(await entrar("bia"));
    // O dela só recebe se o alerta tiver saído antes de os avisos pararem.
    expect([...h.pushes].sort()).toEqual(["celular-da-bia", "celular-do-caio"]);
    expect([await ativos("bia"), await ativos("caio")]).toEqual([0, 1]);
    const registros = await getAuditoriaStore().listar(10);
    expect(registros).toMatchObject([{ acao: "sessoes.encerradas", alvo: "bia@teste.test", email: "bia@teste.test", ip: "203.0.113.9" }]);
    expect(await getNotificacaoStore().listPara("caio@teste.test")).toMatchObject([{ titulo: "Financeiro: sessões encerradas" }]);
  });

  it("a falha da auditoria ou do alerta não impede que o aparelho perca o acesso", async () => {
    const [notebook, celular] = [await entrar("bia"), await entrar("bia")];
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(getAuditoriaStore(), "inserir").mockRejectedValue(new Error("banco fora"));
    vi.spyOn(getNotificacaoStore(), "criar").mockRejectedValue(new Error("banco fora"));
    vi.spyOn(getPushStore(), "pausarTodasDe").mockRejectedValue(new Error("banco fora"));
    expect((await sairDeTodos(notebook)).status).toBe(200);
    expect([await quem(notebook), await quem(celular)]).toEqual(["bia", null]);
  });
});

describe("administrador encerra as sessões de outra pessoa", { timeout: 30_000 }, () => {
  it("derruba as dela, mantém a senha dela e a sessão de quem pediu", async () => {
    const [ti, ana] = [await entrar("ti"), await entrar("ana")];
    expect((await encerrarDe(ti, "ana")).status).toBe(200);
    expect([await quem(ti), await quem(ana)]).toEqual(["ti", null]);
    await entrar("ana", ana);
    expect(await quem(ana)).toBe("ana");
  });

  it("de um sócio, mesmo sem ter acesso ao Financeiro, com registro e alerta", async () => {
    const [ti, bia] = [await entrar("ti"), await entrar("bia")];
    expect((await encerrarDe(ti, "bia")).status).toBe(200);
    expect(await quem(bia)).toBeNull();
    expect(await getAuditoriaStore().listar(10)).toMatchObject([{ acao: "sessoes.encerradas", alvo: "bia@teste.test", email: "ti@teste.test" }]);
    for (const e of ["bia@teste.test", "caio@teste.test"]) {
      expect(await getNotificacaoStore().listPara(e)).toMatchObject([{ mensagem: expect.stringContaining("encerrou as sessões de bia Fictícia") }]);
    }
  });

  it("recusa quem não é administrador, a própria conta e quem não existe", async () => {
    const [ti, ana] = [await entrar("ti"), await entrar("ana")];
    expect((await encerrarDe(new Map(), "ana")).status).toBe(401);
    expect((await encerrarDe(ana, "ti")).status).toBe(403);
    expect((await encerrarDe(ti, "ti")).status).toBe(400);
    expect((await encerrarDe(ti, "ninguem")).status).toBe(404);
    expect([await quem(ti), await quem(ana)]).toEqual(["ti", "ana"]);
  });
});

describe("armazenamento", () => {
  it("dois pedidos ao mesmo tempo somam dois, e editar a conta não desfaz", async () => {
    const store = await users();
    await Promise.all([store.encerrarSessoes("ana"), store.update("ana", { name: "Outro nome" }), store.encerrarSessoes("ana")]);
    expect(await noBanco("ana")).toMatchObject({ name: "Outro nome", sessaoVersao: 2 });
    expect(await store.encerrarSessoes("ninguem")).toBeNull();
    expect(sqlDeAtualizacao("ana", { name: "x", sessaoVersao: 0 } as never, "agora").sql).not.toContain("sessao_versao");
  });

  it("em produção, a coluna nasce em 0 e a soma é feita pelo próprio banco", async () => {
    vi.stubEnv("POSTGRES_URL", "postgres://teste");
    esquecer();
    const store = await users();
    expect((await store.encerrarSessoes("ana"))?.sessaoVersao).toBe(7); // o que o banco devolveu
    const enviados = h.consultas.map((c) => c.sql);
    expect(enviados).toContain("ALTER TABLE users ADD COLUMN IF NOT EXISTS sessao_versao integer NOT NULL DEFAULT 0");
    expect(SQL_ENCERRAR_SESSOES).toMatch(/SET sessao_versao = sessao_versao \+ 1,/);
    expect(h.consultas.at(-1)).toMatchObject({ sql: SQL_ENCERRAR_SESSOES, valores: ["ana", expect.any(String)] });
  });
});
