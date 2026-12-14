import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * O cadastro de fornecedores pelas ROTAS de verdade (store num diretório
 * temporário, só a sessão fingida): todos consultam, cadastram e corrigem; só o
 * administrador exclui.
 */

type Quem = { email: string; name: string; role: string };
const PAULO: Quem = { email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const TIAGO: Quem = { email: "tiago@gta.com", name: "Tiago Mendes", role: "member" };
const ADMIN: Quem = { email: "admin@gta.com", name: "Rafael", role: "admin" };

let usuarioAtual: Quem | null = PAULO;

vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));

let r: {
  lista: typeof import("@/app/api/fornecedores/route");
  id: typeof import("@/app/api/fornecedores/[id]/route");
};
let cwdOriginal: string;
let tmp: string;

const req = (corpo: unknown, metodo = "POST") => new Request("http://localhost/api/fornecedores", { method: metodo, body: JSON.stringify(corpo) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

async function como<T>(quem: Quem | null, fn: () => Promise<T>): Promise<T> {
  const antes = usuarioAtual;
  usuarioAtual = quem;
  try {
    return await fn();
  } finally {
    usuarioAtual = antes;
  }
}

const MODELO = {
  nome: "Elétrica Modelo",
  razaoSocial: "Modelo Materiais Elétricos Ltda",
  documento: "00.000.000/0001-00",
  cidade: "Anápolis",
  uf: "GO",
  site: "www.exemplo.com.br",
  categorias: ["Cabos e condutores", "Material elétrico em geral"],
  contatos: [
    { nome: "Marcos Silva", funcao: "Vendedor", telefone: "(62) 99999-0000", email: "vendas@exemplo.com.br" },
    { nome: "", funcao: "", telefone: "", email: "" },
  ],
  condicoes: "Entrega em 2 dias úteis. Pedido mínimo de R$ 300.",
  cotacao: "Enviar a lista pelo WhatsApp do vendedor.",
  observacoes: "",
};

const ids: Record<string, string> = {};

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fornecedores-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/fornecedores/route"),
    id: await import("@/app/api/fornecedores/[id]/route"),
  };
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Fornecedores", () => {
  it("sem sessão, nada", async () => {
    expect((await como(null, () => r.lista.GET())).status).toBe(401);
    expect((await como(null, () => r.lista.POST(req(MODELO)))).status).toBe(401);
    expect((await como(null, () => r.id.PATCH(req({}, "PATCH"), ctx("x")))).status).toBe(401);
    expect((await como(null, () => r.id.DELETE(req({}, "DELETE"), ctx("x")))).status).toBe(401);
  });

  it("qualquer pessoa logada cadastra; o servidor carimba quem cadastrou e arruma as listas", async () => {
    const res = await como(PAULO, () => r.lista.POST(req(MODELO)));
    expect(res.status).toBe(201);
    const f = (await corpoDe(res)).fornecedor;
    expect(f).toMatchObject({
      nome: "Elétrica Modelo", cidade: "Anápolis", uf: "GO", criadoPor: PAULO.email, criadoPorNome: "Paulo Souza",
      // Na ordem da lista de categorias, e sem a linha de contato em branco.
      categorias: ["Material elétrico em geral", "Cabos e condutores"],
      contatos: [{ nome: "Marcos Silva", funcao: "Vendedor", telefone: "(62) 99999-0000", email: "vendas@exemplo.com.br" }],
    });
    ids.modelo = f.id;

    ids.agua = (await corpoDe(await como(TIAGO, () => r.lista.POST(req({ nome: "Água Viva Solar" }))))).fornecedor.id;
    ids.zeta = (await corpoDe(await como(TIAGO, () => r.lista.POST(req({ nome: "Zeta Iluminação", categorias: ["Iluminação"] }))))).fornecedor.id;
  });

  it("recusa o cadastro sem nome e o e-mail malformado, dizendo o que há de errado", async () => {
    const semNome = await como(PAULO, () => r.lista.POST(req({ nome: " " })));
    expect(semNome.status).toBe(422);
    expect((await corpoDe(semNome)).error).toBe("Informe o nome.");

    const email = await como(PAULO, () => r.lista.POST(req({ nome: "X", contatos: [{ nome: "A" }, { nome: "B", email: "sem-arroba" }] })));
    expect(email.status).toBe(422);
    expect((await corpoDe(email)).error).toBe("Contato 2: E-mail inválido.");

    expect((await como(PAULO, () => r.lista.POST(req({ nome: "X", categorias: ["Padaria"] })))).status).toBe(422);
    expect((await como(PAULO, () => r.lista.POST(new Request("http://localhost", { method: "POST", body: "{" })))).status).toBe(400);
  });

  it("a lista vem em ordem alfabética do português, para todos", async () => {
    const lista = (await corpoDe(await como(TIAGO, () => r.lista.GET()))).fornecedores as { nome: string }[];
    // "Água" antes de "Elétrica": o acento não joga o nome para o fim.
    expect(lista.map((f) => f.nome)).toEqual(["Água Viva Solar", "Elétrica Modelo", "Zeta Iluminação"]);
  });

  it("qualquer pessoa corrige, e só o que veio muda", async () => {
    const res = await como(TIAGO, () => r.id.PATCH(req({ observacoes: "Atende também aos sábados." }, "PATCH"), ctx(ids.modelo)));
    expect(res.status).toBe(200);
    const f = (await corpoDe(res)).fornecedor;
    expect(f).toMatchObject({
      observacoes: "Atende também aos sábados.", nome: "Elétrica Modelo", cidade: "Anápolis", criadoPor: PAULO.email,
      categorias: ["Material elétrico em geral", "Cabos e condutores"],
    });
    expect(f.contatos).toHaveLength(1);

    // As listas são trocadas inteiras: mandar os contatos é dizer quais ficam.
    const semContato = await corpoDe(await como(TIAGO, () => r.id.PATCH(req({ contatos: [], categorias: ["Iluminação"] }, "PATCH"), ctx(ids.modelo))));
    expect(semContato.fornecedor).toMatchObject({ contatos: [], categorias: ["Iluminação"], observacoes: "Atende também aos sábados." });

    expect((await como(TIAGO, () => r.id.PATCH(req({ nome: "" }, "PATCH"), ctx(ids.modelo)))).status).toBe(422);
    expect((await como(TIAGO, () => r.id.PATCH(req({ nome: "Y" }, "PATCH"), ctx("qualquer")))).status).toBe(404);
    expect((await como(TIAGO, () => r.id.PATCH(req({ nome: "Y" }, "PATCH"), ctx("33333333-3333-4333-8333-333333333333")))).status).toBe(404);
  });

  it("só o administrador exclui", async () => {
    const excluir = (quem: Quem, id: string) => como(quem, () => r.id.DELETE(req({}, "DELETE"), ctx(id)));
    const recusado = await excluir(PAULO, ids.modelo);
    expect(recusado.status).toBe(403);
    expect((await corpoDe(recusado)).error).toBe("Só um administrador pode excluir um fornecedor.");

    expect((await excluir(ADMIN, ids.modelo)).status).toBe(200);
    expect((await excluir(ADMIN, ids.modelo)).status).toBe(404);
    expect((await excluir(ADMIN, "qualquer")).status).toBe(404);
    const lista = (await corpoDe(await como(PAULO, () => r.lista.GET()))).fornecedores as { nome: string }[];
    expect(lista.map((f) => f.nome)).toEqual(["Água Viva Solar", "Zeta Iluminação"]);
  });
});
