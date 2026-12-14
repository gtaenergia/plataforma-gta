import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Os relatórios gerados pelas ROTAS de verdade (stores num diretório
 * temporário, só a sessão fingida): quem guarda o quê, o que cada um enxerga na
 * lista, e quem exclui.
 */

type Quem = { email: string; name: string; role: string; verEquipe?: boolean };
const PAULO: Quem = { email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const TIAGO: Quem = { email: "tiago@gta.com", name: "Tiago Mendes", role: "member" };
/** Acompanha a equipe, sem ser administradora. */
const GESTORA: Quem = { email: "gestora@gta.com", name: "Renata Lima", role: "member", verEquipe: true };
const ADMIN: Quem = { email: "admin@gta.com", name: "Rafael", role: "admin" };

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

let r: {
  lista: typeof import("@/app/api/expediente/relatorios/route");
  id: typeof import("@/app/api/expediente/relatorios/[id]/route");
};
let cwdOriginal: string;
let tmp: string;

const SEGUNDA = "2026-10-05";
const req = (corpo: unknown) => new Request("http://localhost/api/expediente/relatorios", { method: "POST", body: JSON.stringify(corpo) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

/** A casca do modelo, com um campo que o servidor não conhece (tem de voltar intacto). */
const modelo = (alvo: string) => ({
  arquivo: `Expediente - semana de 05-10 a 11-10-2026 - ${alvo} - situação em 08-10 15h20`,
  titulo: "Semana de 05/10 a 11/10/2026",
  escopo: alvo,
  situacaoEm: "08/10/2026 às 15:20",
  equipe: alvo === "Toda a equipe" ? { indicadores: [], linhas: [], dias: [], situacao: [], pendentes: [] } : null,
  pessoas: [{ email: "x@gta.com", nome: alvo, dias: [{ dia: SEGUNDA, metas: [{ descricao: "Levantar as cargas — “bloco A”" }] }] }],
});

async function como<T>(quem: Quem | null, fn: () => Promise<T>): Promise<T> {
  const antes = usuarioAtual;
  usuarioAtual = quem;
  try {
    return await fn();
  } finally {
    usuarioAtual = antes;
  }
}
/** Um respiro antes de cada geração: a ordem da lista é a do instante gravado, em milissegundos. */
const gerar = async (quem: Quem, corpo: Record<string, unknown>) => {
  await new Promise((ok) => setTimeout(ok, 5));
  return como(quem, () => r.lista.POST(req({ semana: SEGUNDA, ...corpo })));
};
const listar = async (quem: Quem) =>
  (await corpoDe(await como(quem, () => r.lista.GET()))).relatorios as { id: string; alvo: string; podeExcluir: boolean; relatorio?: unknown }[];

const ids: Record<string, string> = {};

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relatorios-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/expediente/relatorios/route"),
    id: await import("@/app/api/expediente/relatorios/[id]/route"),
  };
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Relatórios gerados", () => {
  it("sem sessão, nada", async () => {
    expect((await como(null, () => r.lista.GET())).status).toBe(401);
    expect((await como(null, () => r.lista.POST(req({})))).status).toBe(401);
    expect((await como(null, () => r.id.GET(new Request("http://localhost"), ctx("x")))).status).toBe(401);
  });

  it("cada um guarda o próprio; o da equipe e o de outra pessoa pedem a permissão de ver a equipe", async () => {
    const proprio = await gerar(PAULO, { escopo: "pessoa", relatorio: modelo("Paulo Souza") });
    expect(proprio.status).toBe(201);
    const gravado = (await corpoDe(proprio)).relatorio;
    expect(gravado).toMatchObject({
      semana: SEGUNDA, escopo: "pessoa", pessoaEmail: PAULO.email, alvo: "Paulo Souza", titulo: "Semana de 05/10 a 11/10/2026",
      situacaoEm: "08/10/2026 às 15:20", geradoPor: PAULO.email, geradoPorNome: "Paulo Souza", podeExcluir: true,
    });
    expect(gravado.relatorio).toBeUndefined();
    ids.paulo = gravado.id;

    expect((await gerar(PAULO, { escopo: "equipe", relatorio: modelo("Toda a equipe") })).status).toBe(403);
    expect((await gerar(PAULO, { escopo: "pessoa", pessoaEmail: TIAGO.email, relatorio: modelo("Tiago Mendes") })).status).toBe(403);

    ids.equipe = (await corpoDe(await gerar(GESTORA, { escopo: "equipe", relatorio: modelo("Toda a equipe") }))).relatorio.id;
    const deTiago = (await corpoDe(await gerar(GESTORA, { escopo: "pessoa", pessoaEmail: "Tiago@GTA.com", relatorio: modelo("Tiago Mendes") }))).relatorio;
    expect(deTiago).toMatchObject({ pessoaEmail: TIAGO.email, geradoPor: GESTORA.email });
    ids.tiago = deTiago.id;
  });

  it("recusa a semana que não começa na segunda-feira e o modelo sem a casca", async () => {
    expect((await gerar(PAULO, { semana: "2026-10-06", escopo: "pessoa", relatorio: modelo("Paulo Souza") })).status).toBe(422);
    expect((await gerar(PAULO, { semana: "2026-02-30", escopo: "pessoa", relatorio: modelo("Paulo Souza") })).status).toBe(422);
    expect((await gerar(PAULO, { escopo: "pessoa", relatorio: { titulo: "x" } })).status).toBe(422);
    expect((await gerar(PAULO, { escopo: "todos", relatorio: modelo("Paulo Souza") })).status).toBe(422);
    expect((await como(PAULO, () => r.lista.POST(new Request("http://localhost", { method: "POST", body: "{" })))).status).toBe(400);
  });

  it("a lista mostra só o que a pessoa pode ver, do mais recente para o mais antigo, sem o modelo", async () => {
    expect((await listar(PAULO)).map((x) => x.id)).toEqual([ids.paulo]);
    // O relatório de Tiago foi gerado pela gestora: ele vê, mas não exclui.
    expect(await listar(TIAGO)).toMatchObject([{ id: ids.tiago, podeExcluir: false }]);

    const gestora = await listar(GESTORA);
    expect(gestora.map((x) => x.id)).toEqual([ids.tiago, ids.equipe, ids.paulo]);
    expect(gestora.map((x) => x.podeExcluir)).toEqual([true, true, false]);
    expect(gestora.every((x) => x.relatorio === undefined)).toBe(true);
    expect((await listar(ADMIN)).map((x) => x.podeExcluir)).toEqual([true, true, true]);
  });

  it("baixar traz o modelo intacto; o que a pessoa não pode ver responde como o que não existe", async () => {
    const res = await como(PAULO, () => r.id.GET(new Request("http://localhost"), ctx(ids.paulo)));
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).relatorio).toMatchObject({ id: ids.paulo, arquivo: modelo("Paulo Souza").arquivo, relatorio: modelo("Paulo Souza") });

    expect((await como(PAULO, () => r.id.GET(new Request("http://localhost"), ctx(ids.equipe)))).status).toBe(404);
    expect((await como(PAULO, () => r.id.GET(new Request("http://localhost"), ctx(ids.tiago)))).status).toBe(404);
    expect((await como(GESTORA, () => r.id.GET(new Request("http://localhost"), ctx(ids.equipe)))).status).toBe(200);
    expect((await como(TIAGO, () => r.id.GET(new Request("http://localhost"), ctx(ids.tiago)))).status).toBe(200);
    // Id que não é uuid, e uuid que não existe.
    expect((await como(ADMIN, () => r.id.GET(new Request("http://localhost"), ctx("qualquer")))).status).toBe(404);
    expect((await como(ADMIN, () => r.id.GET(new Request("http://localhost"), ctx("33333333-3333-4333-8333-333333333333")))).status).toBe(404);
  });

  it("exclui quem gerou, ou um administrador", async () => {
    const excluir = (quem: Quem, id: string) => como(quem, () => r.id.DELETE(new Request("http://localhost", { method: "DELETE" }), ctx(id)));
    // Paulo nem vê o da equipe; Tiago vê o dele, mas quem gerou foi a gestora.
    expect((await excluir(PAULO, ids.equipe)).status).toBe(404);
    expect((await excluir(TIAGO, ids.tiago)).status).toBe(403);
    expect((await excluir(GESTORA, ids.paulo)).status).toBe(403);

    expect((await excluir(GESTORA, ids.tiago)).status).toBe(200);
    expect((await excluir(ADMIN, ids.paulo)).status).toBe(200);
    expect((await listar(ADMIN)).map((x) => x.id)).toEqual([ids.equipe]);
    expect((await excluir(ADMIN, ids.paulo)).status).toBe(404);
  });
});
