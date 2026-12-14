import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { TAMANHO_MAXIMO_MANUAL, ehPdf, nomeDoArquivo, tamanhoLegivel } from "@/lib/ajuda/manuais";

/**
 * Os manuais de Ajuda pelas ROTAS de verdade (store num diretório temporário,
 * só a sessão fingida): quem envia, o que é aceito como manual, e o arquivo
 * que volta no download.
 */

type Quem = { email: string; name: string; role: string };
const PAULO: Quem = { email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const ADMIN: Quem = { email: "admin@gta.com", name: "Rafael", role: "admin" };

let usuarioAtual: Quem | null = ADMIN;
vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));

let r: {
  lista: typeof import("@/app/api/ajuda/manuais/route");
  id: typeof import("@/app/api/ajuda/manuais/[id]/route");
  arquivo: typeof import("@/app/api/ajuda/manuais/[id]/arquivo/route");
};
let cwdOriginal: string;
let tmp: string;

const pdf = (texto: string) => Buffer.from(`%PDF-1.7\n${texto}\n%%EOF\n`, "latin1");
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

function formulario(campos: Record<string, string>, arquivo?: { nome: string; bytes: Buffer; tipo?: string }): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  if (arquivo) f.set("arquivo", new File([new Uint8Array(arquivo.bytes)], arquivo.nome, { type: arquivo.tipo ?? "application/pdf" }));
  return f;
}
const pedido = (metodo: string, form?: FormData) => new Request("http://localhost/api/ajuda/manuais", { method: metodo, body: form });

async function como<T>(quem: Quem | null, fn: () => Promise<T>): Promise<T> {
  const antes = usuarioAtual;
  usuarioAtual = quem;
  try {
    return await fn();
  } finally {
    usuarioAtual = antes;
  }
}
const enviar = (quem: Quem | null, form: FormData) => como(quem, () => r.lista.POST(pedido("POST", form)));
const listar = async (quem: Quem) => (await corpoDe(await como(quem, () => r.lista.GET()))).manuais as { id: string; titulo: string; conteudo?: unknown }[];

const ids: Record<string, string> = {};

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "manuais-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/ajuda/manuais/route"),
    id: await import("@/app/api/ajuda/manuais/[id]/route"),
    arquivo: await import("@/app/api/ajuda/manuais/[id]/arquivo/route"),
  };
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Manuais de Ajuda", () => {
  it("sem sessão, nada; e só administrador envia", async () => {
    expect((await como(null, () => r.lista.GET())).status).toBe(401);
    expect((await enviar(null, formulario({ titulo: "x" }, { nome: "x.pdf", bytes: pdf("x") }))).status).toBe(401);
    expect((await como(null, () => r.arquivo.GET(pedido("GET"), ctx("x")))).status).toBe(401);
    const recusado = await enviar(PAULO, formulario({ titulo: "Tutorial" }, { nome: "t.pdf", bytes: pdf("x") }));
    expect(recusado.status).toBe(403);
    expect(await listar(PAULO)).toEqual([]);
  });

  it("o administrador envia o PDF, e a lista o mostra sem o conteúdo, em ordem alfabética", async () => {
    const solar = await enviar(ADMIN, formulario(
      { titulo: "  Orçamento solar  ", descricao: "Do consumo à proposta." },
      { nome: "C:\\docs\\Manual - Orçamento Solar.PDF", bytes: pdf("solar") },
    ));
    expect(solar.status).toBe(201);
    const gravado = (await corpoDe(solar)).manual;
    expect(gravado).toMatchObject({
      titulo: "Orçamento solar", descricao: "Do consumo à proposta.", nomeArquivo: "Manual - Orçamento Solar.pdf",
      tamanho: pdf("solar").length, enviadoPor: ADMIN.email, enviadoPorNome: "Rafael",
    });
    expect(gravado.conteudo).toBeUndefined();
    ids.solar = gravado.id;

    ids.expediente = (await corpoDe(await enviar(ADMIN, formulario({ titulo: "Expediente" }, { nome: "tutorial.pdf", bytes: pdf("expediente") })))).manual.id;

    const lista = await listar(PAULO);
    expect(lista.map((m) => m.titulo)).toEqual(["Expediente", "Orçamento solar"]);
    expect(lista.every((m) => m.conteudo === undefined)).toBe(true);
  });

  it("recusa o que não é um manual: sem título, sem arquivo, outro formato e arquivo grande demais", async () => {
    expect((await enviar(ADMIN, formulario({ titulo: "  " }, { nome: "a.pdf", bytes: pdf("a") }))).status).toBe(422);
    expect((await enviar(ADMIN, formulario({ titulo: "Sem arquivo" }))).status).toBe(422);
    // A extensão e o tipo dizem PDF; o conteúdo, não.
    const falso = await enviar(ADMIN, formulario({ titulo: "Planilha" }, { nome: "planilha.pdf", bytes: Buffer.from("PK\u0003\u0004 planilha") }));
    expect(falso.status).toBe(415);
    expect((await corpoDe(falso)).error).toBe("Envie o manual em PDF.");
    const grande = await enviar(ADMIN, formulario({ titulo: "Grande" }, { nome: "g.pdf", bytes: Buffer.concat([pdf("g"), Buffer.alloc(TAMANHO_MAXIMO_MANUAL)]) }));
    expect(grande.status).toBe(413);
    expect((await como(ADMIN, () => r.lista.POST(new Request("http://localhost", { method: "POST", body: "{}" })))).status).toBe(400);
    expect(await listar(ADMIN)).toHaveLength(2);
  });

  it("qualquer pessoa autenticada baixa o arquivo, com o nome e os bytes enviados", async () => {
    const res = await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx(ids.solar)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(
      `attachment; filename="Manual - Or_amento Solar.pdf"; filename*=UTF-8''Manual%20-%20Or%C3%A7amento%20Solar.pdf`,
    );
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(Buffer.from(await res.arrayBuffer()).equals(pdf("solar"))).toBe(true);

    expect((await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx("qualquer")))).status).toBe(404);
    expect((await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx("33333333-3333-4333-8333-333333333333")))).status).toBe(404);
  });

  it("editar corrige o texto sem mexer no arquivo, e trocar o arquivo traz a versão nova", async () => {
    const editar = (quem: Quem, id: string, form: FormData) => como(quem, () => r.id.PATCH(pedido("PATCH", form), ctx(id)));
    expect((await editar(PAULO, ids.expediente, formulario({ titulo: "Outro" }))).status).toBe(403);
    expect((await editar(ADMIN, "33333333-3333-4333-8333-333333333333", formulario({ titulo: "Outro" }))).status).toBe(404);

    // Só o texto: o arquivo, o tamanho e quem enviou continuam os mesmos.
    const texto = (await corpoDe(await editar(ADMIN, ids.expediente, formulario({ titulo: "Tutorial do Expediente", descricao: "Da meta ao relatório." })))).manual;
    expect(texto).toMatchObject({ titulo: "Tutorial do Expediente", descricao: "Da meta ao relatório.", nomeArquivo: "tutorial.pdf", tamanho: pdf("expediente").length });
    const mesmo = await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx(ids.expediente)));
    expect(Buffer.from(await mesmo.arrayBuffer()).equals(pdf("expediente"))).toBe(true);

    // Arquivo novo, sem repetir o título: o título fica e o PDF muda.
    const novo = (await corpoDe(await editar(ADMIN, ids.expediente, formulario({}, { nome: "tutorial-v2.pdf", bytes: pdf("expediente, versão 2") })))).manual;
    expect(novo).toMatchObject({ titulo: "Tutorial do Expediente", nomeArquivo: "tutorial-v2.pdf", tamanho: pdf("expediente, versão 2").length });
    const baixado = await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx(ids.expediente)));
    expect(Buffer.from(await baixado.arrayBuffer()).equals(pdf("expediente, versão 2"))).toBe(true);

    expect((await editar(ADMIN, ids.expediente, formulario({ titulo: "" }))).status).toBe(422);
    expect((await editar(ADMIN, ids.expediente, formulario({}, { nome: "x.pdf", bytes: Buffer.from("não é pdf") }))).status).toBe(415);
  });

  it("só o administrador exclui, e o excluído some da lista e do download", async () => {
    const excluir = (quem: Quem, id: string) => como(quem, () => r.id.DELETE(pedido("DELETE"), ctx(id)));
    expect((await excluir(PAULO, ids.solar)).status).toBe(403);
    expect((await excluir(ADMIN, ids.solar)).status).toBe(200);
    expect((await excluir(ADMIN, ids.solar)).status).toBe(404);
    expect((await listar(PAULO)).map((m) => m.id)).toEqual([ids.expediente]);
    expect((await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx(ids.solar)))).status).toBe(404);
  });
});

describe("regras dos manuais", () => {
  it("ehPdf olha o conteúdo, não o nome", () => {
    expect(ehPdf(pdf("x"))).toBe(true);
    expect(ehPdf(Buffer.from("%PDF"))).toBe(false);
    expect(ehPdf(Buffer.from("<html>%PDF-"))).toBe(false);
    expect(ehPdf(Buffer.alloc(0))).toBe(false);
  });

  it("nomeDoArquivo tira o caminho e os caracteres recusados, e garante o .pdf", () => {
    expect(nomeDoArquivo("C:\\pasta\\Tutorial - Expediente.PDF", "x")).toBe("Tutorial - Expediente.pdf");
    expect(nomeDoArquivo("/home/ana/manual: versão 2?.pdf", "x")).toBe("manual versão 2.pdf");
    expect(nomeDoArquivo("", "Orçamento solar")).toBe("Orçamento solar.pdf");
    expect(nomeDoArquivo(".pdf", "")).toBe("Manual.pdf");
  });

  it("tamanhoLegivel", () => {
    expect(tamanhoLegivel(1172370)).toBe("1,1 MB");
    expect(tamanhoLegivel(480 * 1024)).toBe("480 kB");
    expect(tamanhoLegivel(10)).toBe("1 kB");
  });
});
