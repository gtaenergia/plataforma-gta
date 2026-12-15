import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { conferirArquivo, nomeDoArquivo } from "@/lib/documentos/arquivos";
import { carimbo, cpfValido, qualificacao, type DadosDaFicha } from "@/lib/documentos/engenheiros";

/**
 * Documentos pelas ROTAS de verdade (stores num diretório temporário, só a
 * sessão fingida): qualquer pessoa envia e troca um documento, só o
 * administrador exclui; as fichas dos engenheiros, todos veem e só o
 * administrador altera. Dados fictícios.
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
  engenheiros: typeof import("@/app/api/engenheiros/route");
  engenheiro: typeof import("@/app/api/engenheiros/[id]/route");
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
const json = (metodo: string, corpo: unknown) => new Request("http://localhost/api/engenheiros", { method: metodo, body: JSON.stringify(corpo) });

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

const FICHA: DadosDaFicha = {
  nome: "João Pereira da Silva",
  profissao: "Engenheiro eletricista",
  nacionalidade: "Brasileiro",
  estadoCivil: "casado",
  cpf: "52998224725",
  rg: "1234567 SSP/GO",
  crea: "CREA-GO nº 1018765432/D",
  rnp: "1018765432",
  endereco: "Rua 10, nº 100, Setor Central, Goiânia/GO, CEP 74000-000",
  email: "joao@exemplo.com.br",
  telefone: "(62) 99999-0000",
};

const ids: Record<string, string> = {};

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "documentos-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/documentos/route"),
    id: await import("@/app/api/documentos/[id]/route"),
    arquivo: await import("@/app/api/documentos/[id]/arquivo/route"),
    engenheiros: await import("@/app/api/engenheiros/route"),
    engenheiro: await import("@/app/api/engenheiros/[id]/route"),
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
    const res = await enviar(PAULO, formulario({ titulo: "Modelo de procuração", descricao: "Para protocolo" }, { nome: "C:\\pasta\\Procuração: modelo.docx", bytes: DOCX }));
    expect(res.status).toBe(201);
    const { documento } = await corpoDe(res);
    ids.procuracao = documento.id;
    expect(documento).toMatchObject({
      titulo: "Modelo de procuração",
      descricao: "Para protocolo",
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

  it("a lista não traz o conteúdo", async () => {
    const { documentos } = await corpoDe(await como(TIAGO, () => r.lista.GET()));
    expect(documentos).toHaveLength(1);
    expect(documentos[0]).not.toHaveProperty("conteudo");
  });

  it("outra pessoa troca o arquivo (até de tipo); o download traz o novo, com o tipo certo e sem cache", async () => {
    const res = await como(TIAGO, () => r.id.PATCH(pedido("PATCH", formulario({ descricao: "Versão 2026" }, { nome: "procuracao-v2.pdf", bytes: PDF })), ctx(ids.procuracao)));
    expect(res.status).toBe(200);
    const { documento } = await corpoDe(res);
    expect(documento).toMatchObject({ titulo: "Modelo de procuração", descricao: "Versão 2026", nomeArquivo: "procuracao-v2.pdf", enviadoPor: "tiago@gta.com" });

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

describe("Documentos: fichas dos engenheiros", () => {
  it("sem sessão, nada; quem não é administrador vê mas não altera", async () => {
    expect((await como(null, () => r.engenheiros.GET())).status).toBe(401);
    expect((await como(PAULO, () => r.engenheiros.GET())).status).toBe(200);
    const recusado = await como(PAULO, () => r.engenheiros.POST(json("POST", FICHA)));
    expect(recusado.status).toBe(403);
  });

  it("o administrador cadastra; o CPF sai formatado", async () => {
    const res = await como(ADMIN, () => r.engenheiros.POST(json("POST", FICHA)));
    expect(res.status).toBe(201);
    const { engenheiro } = await corpoDe(res);
    ids.joao = engenheiro.id;
    expect(engenheiro).toMatchObject({ nome: "João Pereira da Silva", cpf: "529.982.247-25", atualizadoPor: "admin@gta.com" });
    const { engenheiros } = await corpoDe(await como(TIAGO, () => r.engenheiros.GET()));
    expect(engenheiros.map((e: { nome: string }) => e.nome)).toEqual(["João Pereira da Silva"]);
  });

  it("recusa CPF com dígito errado, e-mail inválido e ficha sem nome", async () => {
    const cpf = await como(ADMIN, () => r.engenheiros.POST(json("POST", { ...FICHA, cpf: "529.982.247-26" })));
    expect(cpf.status).toBe(422);
    expect((await corpoDe(cpf)).error).toMatch(/CPF inválido/);
    expect((await como(ADMIN, () => r.engenheiros.POST(json("POST", { ...FICHA, email: "joao@" })))).status).toBe(422);
    expect((await como(ADMIN, () => r.engenheiros.POST(json("POST", { ...FICHA, nome: " " })))).status).toBe(422);
  });

  it("só o administrador corrige e exclui", async () => {
    expect((await como(PAULO, () => r.engenheiro.PATCH(json("PATCH", FICHA), ctx(ids.joao)))).status).toBe(403);
    const corrigido = await como(ADMIN, () => r.engenheiro.PATCH(json("PATCH", { ...FICHA, estadoCivil: "divorciado" }), ctx(ids.joao)));
    expect(corrigido.status).toBe(200);
    expect((await corpoDe(corrigido)).engenheiro.estadoCivil).toBe("divorciado");
    expect((await como(PAULO, () => r.engenheiro.DELETE(json("DELETE", {}), ctx(ids.joao)))).status).toBe(403);
    expect((await como(ADMIN, () => r.engenheiro.DELETE(json("DELETE", {}), ctx(ids.joao)))).status).toBe(200);
    expect((await como(ADMIN, () => r.engenheiro.PATCH(json("PATCH", FICHA), ctx(ids.joao)))).status).toBe(404);
  });
});

describe("Documentos: textos copiados da ficha", () => {
  it("qualificação numa frase, sem formas de gênero, e campo vazio fica de fora", () => {
    expect(qualificacao({ ...FICHA, cpf: "529.982.247-25" })).toBe(
      "João Pereira da Silva, brasileiro, casado, engenheiro eletricista, RG nº 1234567 SSP/GO, CPF nº 529.982.247-25, CREA-GO nº 1018765432/D, com endereço em Rua 10, nº 100, Setor Central, Goiânia/GO, CEP 74000-000",
    );
    expect(qualificacao({ ...FICHA, nacionalidade: "", estadoCivil: "", rg: "", endereco: "" })).toBe(
      "João Pereira da Silva, engenheiro eletricista, CPF nº 52998224725, CREA-GO nº 1018765432/D",
    );
  });

  it("carimbo: uma linha por dado", () => {
    expect(carimbo(FICHA)).toBe("João Pereira da Silva\nEngenheiro eletricista\nCREA-GO nº 1018765432/D\nRNP 1018765432");
    expect(carimbo({ ...FICHA, rnp: "", profissao: "" })).toBe("João Pereira da Silva\nCREA-GO nº 1018765432/D");
  });

  it("CPF: confere os dígitos verificadores", () => {
    expect(cpfValido("529.982.247-25")).toBe(true);
    expect(cpfValido("529.982.247-26")).toBe(false);
    expect(cpfValido("111.111.111-11")).toBe(false);
    expect(cpfValido("123")).toBe(false);
  });
});
