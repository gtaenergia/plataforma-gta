import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  MAX_ARQUIVOS_CONHECIMENTO,
  MAX_CARACTERES_CONHECIMENTO,
  acharPeloTitulo,
  alterarConhecimentoSchema,
  buscarNoConhecimento,
  indiceDoConhecimento,
  nomeParaBaixar,
  novoConhecimentoSchema,
  sugestaoDoArquivo,
  type ArquivoDeConhecimento,
} from "@/lib/assistente/conhecimento";
import { ErroDeConsulta, acharFerramenta, type Quem } from "@/lib/assistente/ferramentas";

/**
 * A base de conhecimento da assistente: as regras puras (índice, busca, o que
 * se aproveita de um .md carregado), as ROTAS de verdade (store num diretório
 * temporário, só a sessão fingida — só o administrador lê e edita) e a consulta
 * `consultar_conhecimento`, que qualquer pessoa usa pela assistente. Dados
 * fictícios.
 */

type Sessao = { email: string; name: string; role: string };
const PAULO: Sessao = { email: "paulo@gta.com", name: "Paulo Souza", role: "member" };
const ADMIN: Sessao = { email: "carla@gta.com", name: "Carla Prado", role: "admin" };
const QUEM_PAULO: Quem = { email: PAULO.email, nome: PAULO.name, admin: false, podeVerEquipe: false, verFinanceiro: false };

let usuarioAtual: Sessao | null = ADMIN;
// Com a máquina ocupada (a bateria toda rodando), passa dos 5 s padrão.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));

let r: {
  lista: typeof import("@/app/api/admin/conhecimento/route");
  id: typeof import("@/app/api/admin/conhecimento/[id]/route");
};
let cwdOriginal: string;
let tmp: string;

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const corpoDe = async (res: Response) => res.json() as Promise<any>;
const json = (metodo: string, corpo: unknown) =>
  new Request("http://localhost/api/admin/conhecimento", { method: metodo, headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });

async function como<T>(quem: Sessao | null, fn: () => Promise<T>): Promise<T> {
  const antes = usuarioAtual;
  usuarioAtual = quem;
  try {
    return await fn();
  } finally {
    usuarioAtual = antes;
  }
}
const criar = (corpo: unknown, quem: Sessao | null = ADMIN) => como(quem, () => r.lista.POST(json("POST", corpo)));
const alterar = (id: string, corpo: unknown, quem: Sessao | null = ADMIN) => como(quem, () => r.id.PATCH(json("PATCH", corpo), ctx(id)));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const consultar = (entrada: Record<string, unknown>): Promise<any> => {
  const f = acharFerramenta("consultar_conhecimento")!;
  return f.executar(f.esquema.parse(entrada) as never, QUEM_PAULO, new Date("2026-12-16T12:00:00.000Z"));
};

const EQUATORIAL = {
  titulo: "Pedido de ligação nova na Equatorial",
  descricao: "Documentos e passo a passo do protocolo de ligação nova na Equatorial Goiás",
  conteudo:
    "# Ligação nova\n\n1. Reunir a procuração assinada e o documento do titular.\n2. Protocolar no portal da Equatorial.\n\nO prazo de resposta da concessionária é de 30 dias.",
};
const VISTORIA = {
  titulo: "Vistoria de SPDA",
  descricao: "O que levar e o que medir na vistoria de para-raios",
  conteudo: "Levar o terrômetro e a trena. Medir a resistência de aterramento em cada descida.\n\nFotografar as conexões.",
};

const ids: Record<string, string> = {};

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "assistente-conhecimento-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/admin/conhecimento/route"),
    id: await import("@/app/api/admin/conhecimento/[id]/route"),
  };
});

afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("regras da base de conhecimento", () => {
  it("o arquivo precisa de título, descrição e conteúdo, dentro dos limites; o fim de linha do Windows sai", () => {
    expect(novoConhecimentoSchema.safeParse({ titulo: "AB", descricao: "Uma descrição", conteudo: "x" }).success).toBe(false);
    expect(novoConhecimentoSchema.safeParse({ titulo: "Título", descricao: "", conteudo: "x" }).success).toBe(false);
    expect(novoConhecimentoSchema.safeParse({ titulo: "Título", descricao: "Uma descrição", conteudo: "  \n " }).success).toBe(false);
    expect(novoConhecimentoSchema.safeParse({ titulo: "Título", descricao: "Uma descrição", conteudo: "x".repeat(MAX_CARACTERES_CONHECIMENTO + 1) }).success).toBe(false);
    const ok = novoConhecimentoSchema.parse({ titulo: " Título ", descricao: "Uma descrição", conteudo: "﻿Linha 1\r\nLinha 2\r\n\r\n" });
    expect(ok).toEqual({ titulo: "Título", descricao: "Uma descrição", conteudo: "Linha 1\nLinha 2", ativo: true });
    // Na alteração, cada campo é opcional (desativar manda só `ativo`).
    expect(alterarConhecimentoSchema.parse({ ativo: false })).toEqual({ ativo: false });
  });

  it("índice: só o que a assistente vê sempre, por título, e nada quando a base está vazia", () => {
    expect(indiceDoConhecimento([])).toBeNull();
    const indice = indiceDoConhecimento([
      { titulo: "Vistoria de SPDA", descricao: "Para-raios" },
      { titulo: "Ética", descricao: "Código de conduta" },
      { titulo: "Atendimento", descricao: "Como atender o cliente" },
    ])!;
    expect(indice.split("\n").slice(1)).toEqual(['- "Atendimento": Como atender o cliente', '- "Ética": Código de conduta', '- "Vistoria de SPDA": Para-raios']);
    expect(indice).toContain("consultar_conhecimento");
  });

  it("acha o arquivo pelo título sem acento nem caixa, ou pelo único título parecido; ambíguo não vale", () => {
    const lista = [{ titulo: "Pedido de ligação nova" }, { titulo: "Vistoria de SPDA" }, { titulo: "Vistoria de subestação" }];
    expect(acharPeloTitulo(lista, "PEDIDO DE LIGACAO NOVA")?.titulo).toBe("Pedido de ligação nova");
    expect(acharPeloTitulo(lista, "“Vistoria de SPDA”")?.titulo).toBe("Vistoria de SPDA");
    expect(acharPeloTitulo(lista, "ligação nova")?.titulo).toBe("Pedido de ligação nova");
    expect(acharPeloTitulo(lista, "vistoria")).toBeNull();
    expect(acharPeloTitulo(lista, "orçamento")).toBeNull();
  });

  it("busca: todos os termos têm de aparecer; o título pesa mais; os trechos vêm do texto original, com acento", () => {
    const base = (titulo: string, descricao: string, conteudo: string): ArquivoDeConhecimento => ({
      id: titulo, titulo, descricao, conteudo, ativo: true, criadoEm: "", atualizadoEm: "", atualizadoPor: "", atualizadoPorNome: "",
    });
    const arquivos = [
      base("Aterramento", "Medição", "A resistência de aterramento deve ser medida com o terrômetro."),
      base("Vistoria", "Campo", "Na vistoria, conferir o aterramento das descidas."),
      base("Proposta", "Comercial", "Validade de 15 dias."),
    ];
    const r = buscarNoConhecimento(arquivos, "aterramento");
    expect(r.total).toBe(2);
    expect(r.arquivos[0].titulo).toBe("Aterramento");
    expect(buscarNoConhecimento(arquivos, "terrometro").arquivos[0].trechos[0]).toContain("terrômetro");
    expect(buscarNoConhecimento(arquivos, "aterramento validade").total).toBe(0);
    expect(buscarNoConhecimento(arquivos, "a").total).toBe(0);
  });

  it("o .md carregado sugere título e descrição: do cabeçalho do arquivo, do primeiro título, do nome do arquivo", () => {
    expect(sugestaoDoArquivo("x.md", "---\ntitle: Ligação nova\ndescription: Passo a passo do protocolo\n---\n\n# Outro\n\nTexto.")).toEqual({
      titulo: "Ligação nova",
      descricao: "Passo a passo do protocolo",
      conteudo: "# Outro\n\nTexto.",
    });
    const s = sugestaoDoArquivo("vistoria.md", "# Vistoria de **SPDA**\n\n- item\n\nLevar o [terrômetro](https://exemplo.com) e a trena.\n");
    expect(s.titulo).toBe("Vistoria de SPDA");
    expect(s.descricao).toBe("Levar o terrômetro e a trena.");
    expect(sugestaoDoArquivo("pedido_de_ligacao-nova.txt", "Primeira linha.").titulo).toBe("pedido de ligacao nova");
    expect(sugestaoDoArquivo("a.md", `${"palavra ".repeat(60)}`).descricao.length).toBeLessThanOrEqual(240);
  });

  it("o nome para baixar é o título, sem o que o Windows não aceita", () => {
    expect(nomeParaBaixar('Procuração: "modelo" 2026/12')).toBe("Procuração modelo 2026 12.md");
  });
});

describe("rotas da base de conhecimento (só administrador)", () => {
  it("quem não é administrador não lê nem grava; sem sessão, 401", async () => {
    expect((await como(PAULO, () => r.lista.GET())).status).toBe(403);
    expect((await criar(EQUATORIAL, PAULO)).status).toBe(403);
    expect((await como(null, () => r.lista.GET())).status).toBe(401);
    expect((await como(PAULO, () => r.id.GET(new Request("http://localhost"), ctx("qualquer")))).status).toBe(403);
    expect((await como(PAULO, () => r.id.DELETE(new Request("http://localhost"), ctx("qualquer")))).status).toBe(403);
  });

  it("o administrador cria; título repetido (sem acento e sem caixa) é recusado", async () => {
    const res = await criar(EQUATORIAL);
    expect(res.status).toBe(201);
    const { arquivo, resumo } = await corpoDe(res);
    ids.equatorial = arquivo.id;
    expect(arquivo).toMatchObject({ ...EQUATORIAL, ativo: true, atualizadoPor: ADMIN.email, atualizadoPorNome: ADMIN.name });
    expect(resumo).not.toHaveProperty("conteudo");
    expect(resumo.caracteres).toBe(EQUATORIAL.conteudo.length);

    const repetido = await criar({ ...VISTORIA, titulo: "PEDIDO DE LIGACAO NOVA NA EQUATORIAL" });
    expect(repetido.status).toBe(409);
    expect((await corpoDe(repetido)).error).toContain("Já existe um arquivo com esse título");

    expect((await criar({ ...VISTORIA, descricao: "" })).status).toBe(422);
    ids.vistoria = (await corpoDe(await criar(VISTORIA))).arquivo.id;
  });

  it("a lista vem sem o conteúdo e por título; o arquivo inteiro sai pelo id", async () => {
    const { arquivos } = await corpoDe(await r.lista.GET());
    expect(arquivos.map((a: { titulo: string }) => a.titulo)).toEqual([EQUATORIAL.titulo, VISTORIA.titulo]);
    expect(arquivos[0]).not.toHaveProperty("conteudo");
    const { arquivo } = await corpoDe(await r.id.GET(new Request("http://localhost"), ctx(ids.equatorial)));
    expect(arquivo.conteudo).toBe(EQUATORIAL.conteudo);
    expect((await r.id.GET(new Request("http://localhost"), ctx("nao-existe"))).status).toBe(404);
  });

  it("alterar: corrige o texto, desativa e não aceita o título de outro arquivo", async () => {
    const res = await alterar(ids.vistoria, { conteudo: `${VISTORIA.conteudo}\n\nConferir a continuidade das descidas.` });
    expect(res.status).toBe(200);
    expect((await corpoDe(res)).arquivo.conteudo).toContain("continuidade");
    expect((await alterar(ids.vistoria, { titulo: EQUATORIAL.titulo })).status).toBe(409);
    expect((await alterar("nao-existe", { ativo: false })).status).toBe(404);
    expect((await corpoDe(await alterar(ids.vistoria, { ativo: false }))).resumo.ativo).toBe(false);
  });

  it("corpo que não é JSON é recusado", async () => {
    const res = await r.lista.POST(new Request("http://localhost", { method: "POST", body: "isto não é json" }));
    expect(res.status).toBe(400);
  });
});

describe("consultar_conhecimento (a assistente, para qualquer pessoa)", () => {
  it("abre o arquivo ATIVO pelo título e devolve o texto como foi escrito", async () => {
    const texto = await consultar({ titulo: "pedido de ligacao nova na equatorial" });
    expect(typeof texto).toBe("string");
    expect(texto).toContain(`"${EQUATORIAL.titulo}"`);
    expect(texto).toContain("O prazo de resposta da concessionária é de 30 dias.");
  });

  it("arquivo desativado não é aberto nem achado", async () => {
    await expect(consultar({ titulo: VISTORIA.titulo })).rejects.toBeInstanceOf(ErroDeConsulta);
    await expect(consultar({ busca: "terrômetro" })).rejects.toThrow("não tem essa informação sobre a GTA");
  });

  it("busca devolve os arquivos com trechos; título que não bate procura pelas palavras dele", async () => {
    const r1 = await consultar({ busca: "procuração" });
    expect(r1.total).toBe(1);
    expect(r1.arquivos[0].trechos[0]).toContain("procuração assinada");
    const r2 = await consultar({ titulo: "Protocolo na Equatorial" });
    expect(r2.aviso).toContain("Nenhum arquivo com o título");
    expect(r2.arquivos[0].titulo).toBe(EQUATORIAL.titulo);
  });

  it("sem título nem busca a entrada é inválida", () => {
    expect(acharFerramenta("consultar_conhecimento")!.esquema.safeParse({}).success).toBe(false);
  });

  it("excluir tira o arquivo da base; com a base vazia a consulta diz isso", async () => {
    expect((await como(ADMIN, () => r.id.DELETE(new Request("http://localhost"), ctx(ids.vistoria)))).status).toBe(200);
    expect((await como(ADMIN, () => r.id.DELETE(new Request("http://localhost"), ctx(ids.equatorial)))).status).toBe(200);
    expect((await como(ADMIN, () => r.id.DELETE(new Request("http://localhost"), ctx(ids.equatorial)))).status).toBe(404);
    expect(await consultar({ titulo: EQUATORIAL.titulo })).toContain("vazia");
  });

  it(`a base aceita até ${MAX_ARQUIVOS_CONHECIMENTO} arquivos`, async () => {
    const { getConhecimentoStore } = await import("@/lib/assistente/conhecimento-store");
    const store = getConhecimentoStore();
    for (let i = 0; i < MAX_ARQUIVOS_CONHECIMENTO; i++) {
      await store.criar({ titulo: `Arquivo ${i}`, descricao: "Teste de limite", conteudo: "x", ativo: false }, { email: ADMIN.email, nome: ADMIN.name });
    }
    const res = await criar({ ...EQUATORIAL, titulo: "Um a mais" });
    expect(res.status).toBe(409);
    expect((await corpoDe(res)).error).toContain(`${MAX_ARQUIVOS_CONHECIMENTO} arquivos`);
  });
});
