import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { canonizarCategoria, categoriasDe, conferirArquivo, filtrarDocumentos, nomeDoArquivo } from "@/lib/documentos/arquivos";

/**
 * Documentos pelas ROTAS de verdade (store num diretório temporário, só a
 * sessão fingida): qualquer pessoa envia e troca um documento e cria uma
 * categoria; só o administrador exclui. Dados fictícios.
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
  lista: typeof import("@/app/api/documentos/route");
  id: typeof import("@/app/api/documentos/[id]/route");
  arquivo: typeof import("@/app/api/documentos/[id]/arquivo/route");
};
let cwdOriginal: string;
let tmp: string;

const DOCX = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.from("conteudo de um docx de teste")]);
const PDF = Buffer.from("%PDF-1.7\nprocuracao\n%%EOF\n", "latin1");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;

function formulario(campos: Record<string, string>, arquivo?: { nome: string; bytes: Buffer }): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(campos)) f.set(k, v);
  if (arquivo) f.set("arquivo", new File([new Uint8Array(arquivo.bytes)], arquivo.nome));
  return f;
}
const pedido = (metodo: string, form?: FormData) => new Request("http://localhost/api/documentos", { method: metodo, body: form });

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

const ids: Record<string, string> = {};

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "documentos-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/documentos/route"),
    id: await import("@/app/api/documentos/[id]/route"),
    arquivo: await import("@/app/api/documentos/[id]/arquivo/route"),
  };
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Documentos: modelos e documentos internos", () => {
  it("sem sessão, nada", async () => {
    expect((await como(null, () => r.lista.GET())).status).toBe(401);
    expect((await enviar(null, formulario({ titulo: "x" }, { nome: "x.docx", bytes: DOCX }))).status).toBe(401);
    expect((await como(null, () => r.id.PATCH(pedido("PATCH", formulario({})), ctx("x")))).status).toBe(401);
    expect((await como(null, () => r.id.DELETE(pedido("DELETE"), ctx("x")))).status).toBe(401);
    expect((await como(null, () => r.arquivo.GET(pedido("GET"), ctx("x")))).status).toBe(401);
  });

  it("qualquer pessoa envia; o servidor carimba quem enviou e limpa o nome do arquivo", async () => {
    const res = await enviar(
      PAULO,
      formulario({ titulo: "Modelo de procuração", descricao: "Para protocolo", categoria: "  modelos   internos " }, { nome: "C:\\pasta\\Procuração: modelo.docx", bytes: DOCX }),
    );
    expect(res.status).toBe(201);
    const { documento } = await corpoDe(res);
    ids.procuracao = documento.id;
    expect(documento).toMatchObject({
      titulo: "Modelo de procuração",
      descricao: "Para protocolo",
      categoria: "Modelos internos",
      nomeArquivo: "Procuração modelo.docx",
      tamanho: DOCX.length,
      enviadoPor: "paulo@gta.com",
      enviadoPorNome: "Paulo Souza",
    });
  });

  it("recusa tipo não aceito, arquivo que não é o que diz ser, e envio sem título ou sem arquivo", async () => {
    const html = await enviar(PAULO, formulario({ titulo: "Página" }, { nome: "pagina.html", bytes: Buffer.from("<script>alert(1)</script>") }));
    expect(html.status).toBe(415);
    expect((await corpoDe(html)).error).toMatch(/Tipo de arquivo não aceito/);
    const falso = await enviar(PAULO, formulario({ titulo: "Falso" }, { nome: "falso.docx", bytes: Buffer.from("texto simples") }));
    expect(falso.status).toBe(415);
    expect((await corpoDe(falso)).error).toMatch(/não é um \.docx válido/);
    expect((await enviar(PAULO, formulario({ titulo: "" }, { nome: "a.pdf", bytes: PDF }))).status).toBe(422);
    expect((await enviar(PAULO, formulario({ titulo: "Sem arquivo" }))).status).toBe(422);
  });

  it("categoria igual a uma que já existe (sem contar maiúscula nem acento) entra nela; vazia fica sem categoria", async () => {
    const igual = await enviar(TIAGO, formulario({ titulo: "Contrato padrão", categoria: "MODELOS INTERNOS" }, { nome: "contrato.pdf", bytes: PDF }));
    expect((await corpoDe(igual)).documento.categoria).toBe("Modelos internos");
    const sem = await enviar(TIAGO, formulario({ titulo: "Apresentação institucional" }, { nome: "institucional.pdf", bytes: PDF }));
    const { documento } = await corpoDe(sem);
    ids.institucional = documento.id;
    expect(documento.categoria).toBe("");
    const longa = await enviar(TIAGO, formulario({ titulo: "X", categoria: "c".repeat(61) }, { nome: "x.pdf", bytes: PDF }));
    expect(longa.status).toBe(422);
  });

  it("a lista não traz o conteúdo", async () => {
    const { documentos } = await corpoDe(await como(TIAGO, () => r.lista.GET()));
    expect(documentos).toHaveLength(3);
    for (const d of documentos) expect(d).not.toHaveProperty("conteudo");
  });

  it("a edição muda a categoria (e cria uma nova); sem o campo, mantém a atual", async () => {
    const nova = await como(PAULO, () => r.id.PATCH(pedido("PATCH", formulario({ categoria: "apresentações" })), ctx(ids.institucional)));
    expect((await corpoDe(nova)).documento.categoria).toBe("Apresentações");
    const corrigida = await como(PAULO, () => r.id.PATCH(pedido("PATCH", formulario({ categoria: "Apresentações comerciais" })), ctx(ids.institucional)));
    expect((await corpoDe(corrigida)).documento.categoria).toBe("Apresentações comerciais");
    const mantida = await como(PAULO, () => r.id.PATCH(pedido("PATCH", formulario({ titulo: "Apresentação da GTA" })), ctx(ids.institucional)));
    expect((await corpoDe(mantida)).documento).toMatchObject({ titulo: "Apresentação da GTA", categoria: "Apresentações comerciais" });
  });

  it("outra pessoa troca o arquivo (até de tipo); o download traz o novo, com o tipo certo e sem cache", async () => {
    const res = await como(TIAGO, () => r.id.PATCH(pedido("PATCH", formulario({ descricao: "Versão 2026" }, { nome: "procuracao-v2.pdf", bytes: PDF })), ctx(ids.procuracao)));
    expect(res.status).toBe(200);
    const { documento } = await corpoDe(res);
    expect(documento).toMatchObject({
      titulo: "Modelo de procuração",
      descricao: "Versão 2026",
      categoria: "Modelos internos",
      nomeArquivo: "procuracao-v2.pdf",
      enviadoPor: "tiago@gta.com",
    });

    const baixado = await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx(ids.procuracao)));
    expect(baixado.status).toBe(200);
    expect(baixado.headers.get("Content-Type")).toBe("application/pdf");
    expect(baixado.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(baixado.headers.get("Cache-Control")).toBe("private, no-store");
    expect(baixado.headers.get("Content-Disposition")).toContain("attachment;");
    expect(Buffer.from(await baixado.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it("id inexistente ou malformado dá 404", async () => {
    expect((await como(PAULO, () => r.arquivo.GET(pedido("GET"), ctx("nao-e-id")))).status).toBe(404);
    expect((await como(PAULO, () => r.id.PATCH(pedido("PATCH", formulario({ titulo: "x" })), ctx("00000000-0000-4000-8000-000000000000")))).status).toBe(404);
  });

  it("só o administrador exclui", async () => {
    expect((await como(PAULO, () => r.id.DELETE(pedido("DELETE"), ctx(ids.procuracao)))).status).toBe(403);
    expect((await como(ADMIN, () => r.id.DELETE(pedido("DELETE"), ctx(ids.procuracao)))).status).toBe(200);
    expect((await como(ADMIN, () => r.id.DELETE(pedido("DELETE"), ctx(ids.procuracao)))).status).toBe(404);
  });
});

describe("Documentos: tipos de arquivo e nome", () => {
  it("confere o começo do arquivo, não só a extensão", () => {
    expect(conferirArquivo("a.docx", DOCX)).toMatchObject({ extensao: "docx" });
    expect(conferirArquivo("A.PDF", PDF)).toMatchObject({ extensao: "pdf", contentType: "application/pdf" });
    expect(conferirArquivo("notas.txt", Buffer.from("qualquer texto"))).toMatchObject({ extensao: "txt" });
    expect(conferirArquivo("a.pdf", DOCX)).toHaveProperty("erro");
    expect(conferirArquivo("desenho.svg", Buffer.from("<svg/>"))).toHaveProperty("erro");
    expect(conferirArquivo("sem-extensao", PDF)).toHaveProperty("erro");
  });

  it("o nome baixado usa a extensão conferida e cai no título quando o enviado não tem nome", () => {
    expect(nomeDoArquivo("modelo.DOCX", "Título", "docx")).toBe("modelo.docx");
    expect(nomeDoArquivo(".pdf", "Carimbo padrão", "pdf")).toBe("Carimbo padrão.pdf");
  });
});

describe("Documentos: categorias e pesquisa", () => {
  it("categoria: usa a existente, ou a nova com inicial maiúscula", () => {
    const existentes = ["Apresentações", "Modelos de propostas"];
    expect(canonizarCategoria("apresentacoes", existentes)).toBe("Apresentações");
    expect(canonizarCategoria(" modelos  de PROPOSTAS ", existentes)).toBe("Modelos de propostas");
    expect(canonizarCategoria("documentos internos", existentes)).toBe("Documentos internos");
    expect(canonizarCategoria("   ", existentes)).toBe("");
  });

  it("as categorias em uso, sem repetir e em ordem alfabética", () => {
    expect(categoriasDe([{ categoria: "Modelos" }, { categoria: "" }, { categoria: "Apresentações" }, { categoria: "Modelos" }])).toEqual(["Apresentações", "Modelos"]);
  });

  it("pesquisa pelo título ou pelo nome do arquivo, sem diferença de maiúscula nem de acento", () => {
    const lista = [
      { titulo: "Modelo de procuração", nomeArquivo: "procuracao.docx" },
      { titulo: "Apresentação institucional", nomeArquivo: "gta-2026.pptx" },
    ];
    expect(filtrarDocumentos(lista, "PROCURACAO").map((d) => d.titulo)).toEqual(["Modelo de procuração"]);
    expect(filtrarDocumentos(lista, "gta-2026").map((d) => d.titulo)).toEqual(["Apresentação institucional"]);
    expect(filtrarDocumentos(lista, "  ")).toHaveLength(2);
    expect(filtrarDocumentos(lista, "contrato")).toEqual([]);
  });
});
