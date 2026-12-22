import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * As rotas da conversa da proposta: sessão, o que o navegador pode e não pode
 * mandar (anexo de outra conversa, endereço de outro armazenamento), a trava
 * de uma resposta por vez, o fluxo NDJSON e os arquivos.
 */

// Importa rotas e geradores de .docx inteiros: com a bateria toda rodando, passa dos 5 s padrão.
vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({ usuario: null as unknown, cliente: null as unknown }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.usuario }));
vi.mock("@/lib/proposta-ia/servidor", async (original) => ({ ...(await original<object>()), criarCliente: () => h.cliente }));

const ANA = { id: "u1", email: "ana@gta.com", name: "Ana Souza", role: "admin", active: true };
const BRUNO = { id: "u2", email: "bruno@gta.com", name: "Bruno Lima", role: "member", active: true };
const USO = { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

function respostaDeTexto(t: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } };
    },
    finalMessage: async () => ({ id: "m", type: "message", role: "assistant", model: "claude-opus-5-5", stop_reason: "end_turn", usage: USO, content: [{ type: "text", text: t }] }),
  };
}

let cwdOriginal: string;
let tmp: string;
const ctx = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) });

beforeAll(() => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proposta-conversa-rotas-"));
  for (const f of fs.readdirSync(path.join(cwdOriginal, "src/services/_shared")).filter((n) => n.endsWith(".docx"))) {
    fs.mkdirSync(path.join(tmp, "src/services/_shared"), { recursive: true });
    fs.copyFileSync(path.join(cwdOriginal, "src/services/_shared", f), path.join(tmp, "src/services/_shared", f));
  }
  process.chdir(tmp);
  process.env.ANTHROPIC_API_KEY = "teste";
  delete process.env.BLOB_READ_WRITE_TOKEN;
});
afterAll(() => {
  process.chdir(cwdOriginal);
  delete process.env.ANTHROPIC_API_KEY;
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function criarConversa(): Promise<string> {
  h.usuario = ANA;
  const { POST } = await import("@/app/api/proposta-ia/conversas/route");
  const res = await POST();
  expect(res.status).toBe(201);
  return (await res.json()).conversa.id;
}

async function enviarArquivo(conversaId: string, nome: string, conteudo: Buffer | string) {
  const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/anexos/route");
  const corpo = new FormData();
  corpo.append("arquivo", new File([typeof conteudo === "string" ? conteudo : new Uint8Array(conteudo)], nome));
  return POST(new Request(`http://x/api/proposta-ia/conversas/${conversaId}/anexos`, { method: "POST", body: corpo }), ctx({ id: conversaId }));
}

async function lerNdjson(res: Response) {
  const texto = await res.text();
  return texto.split("\n").filter(Boolean).map((l) => JSON.parse(l) as { tipo: string; [k: string]: unknown });
}

describe("conversas", () => {
  it("sem sessão: 401; com sessão: abre com o número reservado e o engenheiro padrão", async () => {
    h.usuario = null;
    const { POST, GET } = await import("@/app/api/proposta-ia/conversas/route");
    expect((await POST()).status).toBe(401);
    const id = await criarConversa();
    const lista = await (await GET()).json();
    const c = lista.conversas.find((x: { id: string }) => x.id === id);
    expect(c.titulo).toMatch(/^Nova proposta nº \d{3}\/\d{4}$/);
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    expect((await getConversasStore().get(id))!.estado.dados.engenheiroResponsavel).toBe("Tito Alves Pereira");
  });
});

describe("mensagens", () => {
  it("valida o corpo e o anexo (tem de ser desta conversa)", async () => {
    const a = await criarConversa();
    const b = await criarConversa();
    const doB = await (await enviarArquivo(b, "nota.txt", "texto")).json();
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/mensagens/route");
    const vazia = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ texto: "" }) }), ctx({ id: a }));
    expect(vazia.status).toBe(422);
    const alheio = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ texto: "oi", anexos: [doB.anexo.id] }) }), ctx({ id: a }));
    expect(alheio.status).toBe(422);
    expect((await alheio.json()).error).toContain("não é desta conversa");
  });

  it("uma resposta por vez: com a conversa ocupada por outra pessoa, 409; no fim do fluxo a trava é solta", async () => {
    const id = await criarConversa();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    expect(await getConversasStore().travar(id, BRUNO.email, 60)).toBe(true);
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/mensagens/route");
    h.usuario = ANA;
    const ocupada = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ texto: "oi" }) }), ctx({ id }));
    expect(ocupada.status).toBe(409);
    expect((await ocupada.json()).ocupadaPor).toBe(BRUNO.email);
    await getConversasStore().soltar(id, BRUNO.email);

    h.cliente = { beta: { messages: { stream: vi.fn(() => respostaDeTexto("Qual é o cliente?")) } }, files: { upload: vi.fn() } };
    const res = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ texto: "Preciso de uma proposta." }) }), ctx({ id }));
    expect(res.headers.get("Content-Type")).toContain("application/x-ndjson");
    const eventos = await lerNdjson(res);
    expect(eventos.map((e) => e.tipo)).toEqual(["mensagem", "texto", "mensagem", "fim"]);
    expect(await getConversasStore().travar(id, BRUNO.email, 1)).toBe(true);
    await getConversasStore().soltar(id, BRUNO.email);

    const { GET } = await import("@/app/api/proposta-ia/conversas/[id]/mensagens/route");
    const novas = await (await GET(new Request(`http://x?depoisDe=1`), ctx({ id }))).json();
    expect(novas.mensagens.map((m: { texto: string }) => m.texto)).toEqual(["Qual é o cliente?"]);
    expect(JSON.stringify(novas)).not.toContain('"url"');
  });
});

describe("cota de mensagens por hora", () => {
  it("mensagens ao mesmo tempo, em conversas diferentes, não passam do limite; a recusada não gasta a cota", async () => {
    const LIA = { id: "u3", email: "lia@gta.com", name: "Lia Prado", role: "member", active: true };
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await criarConversa());
    const { getUsoStore } = await import("@/lib/assistente/uso-store");
    const { ORIGEM_USO } = await import("@/lib/proposta-ia/config");
    const { MENSAGENS_POR_HORA } = await import("@/lib/proposta-ia/conversa/regras");
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/mensagens/route");
    const uso = getUsoStore(ORIGEM_USO);
    const usadas = () => uso.contarDesde(LIA.email, new Date(Date.now() - 3_600_000).toISOString());
    for (let i = 0; i < MENSAGENS_POR_HORA - 1; i++) await uso.iniciar(LIA.email);

    h.usuario = LIA;
    const stream = vi.fn(() => respostaDeTexto("Qual é o cliente?"));
    h.cliente = { beta: { messages: { stream } }, files: { upload: vi.fn() } };
    const enviar = (id: string) => POST(new Request("http://x", { method: "POST", body: JSON.stringify({ texto: "oi" }) }), ctx({ id }));
    const respostas = await Promise.all(ids.map(enviar));
    const aceitas = respostas.filter((r) => r.status === 200);
    await Promise.all(aceitas.map(lerNdjson));
    expect(aceitas.length).toBeLessThanOrEqual(1);
    expect(respostas.filter((r) => r.status === 429)).toHaveLength(6 - aceitas.length);
    expect(stream).toHaveBeenCalledTimes(aceitas.length);
    expect(await usadas()).toBe(MENSAGENS_POR_HORA - 1 + aceitas.length);

    // A conversa da mensagem recusada não fica presa.
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    for (const id of ids) {
      expect(await getConversasStore().travar(id, BRUNO.email, 1)).toBe(true);
      await getConversasStore().soltar(id, BRUNO.email);
    }
  });

  it("a mensagem recusada porque a conversa está ocupada não gasta a cota", async () => {
    const id = await criarConversa();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const { getUsoStore } = await import("@/lib/assistente/uso-store");
    const { ORIGEM_USO } = await import("@/lib/proposta-ia/config");
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/mensagens/route");
    const usadas = () => getUsoStore(ORIGEM_USO).contarDesde(ANA.email, new Date(Date.now() - 3_600_000).toISOString());
    await getConversasStore().travar(id, BRUNO.email, 60);
    const antes = await usadas();
    expect((await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ texto: "oi" }) }), ctx({ id }))).status).toBe(409);
    expect(await usadas()).toBe(antes);
    await getConversasStore().soltar(id, BRUNO.email);
  });
});

/** Um corpo que nunca acaba, contando o que já foi pedido dele. */
function corpoSemFim(comeco = "") {
  const lido = { bytes: 0 };
  const pedaco = new TextEncoder().encode(" ".repeat(64 * 1024));
  const corpo = new ReadableStream<Uint8Array>({
    start(c) {
      if (comeco) c.enqueue(new TextEncoder().encode(comeco));
    },
    pull(c) {
      lido.bytes += pedaco.length;
      // Quem lê sem limite para aqui, com erro, em vez de encher a memória do teste.
      if (lido.bytes > 200 * 1024 * 1024) c.error(new Error("leu sem limite"));
      else c.enqueue(pedaco);
    },
  });
  return { corpo, lido };
}

describe("registrar um envio direto: tamanho e quantidade", () => {
  const LOJA = "https://lojagta123.public.blob.vercel-storage.com";
  beforeAll(() => {
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_LojaGTA123_segredo";
  });
  afterAll(() => {
    delete process.env.BLOB_READ_WRITE_TOKEN;
    vi.unstubAllGlobals();
  });
  async function registrar(id: string, corpo: BodyInit) {
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/anexos/registrar/route");
    return POST(new Request("http://x", { method: "POST", body: corpo, duplex: "half" } as RequestInit), ctx({ id }));
  }
  const pedido = (id: string, arquivo: string) => JSON.stringify({ url: `${LOJA}/propostas/${id}/${arquivo}`, nome: arquivo });

  it("corpo sem fim: recusado depois de poucos KB", async () => {
    const id = await criarConversa();
    const { corpo, lido } = corpoSemFim('{"nome":"');
    expect((await registrar(id, corpo)).status).toBe(413);
    expect(lido.bytes).toBeLessThan(512 * 1024);
  });

  it("arquivo acima do limite no armazenamento: para de baixar no limite, com ou sem o tamanho declarado", async () => {
    const id = await criarConversa();
    const { MAX_BYTES_ANEXO } = await import("@/lib/proposta-ia/conversa/tipos");
    for (const cabecalho of [{}, { "Content-Length": String(MAX_BYTES_ANEXO + 1) }]) {
      const { corpo, lido } = corpoSemFim();
      vi.stubGlobal("fetch", async () => new Response(corpo, { headers: cabecalho as Record<string, string> }));
      expect((await registrar(id, pedido(id, "grande.bin"))).status).toBe(413);
      expect(lido.bytes).toBeLessThan(MAX_BYTES_ANEXO + 1024 * 1024);
    }
  });

  it("quantidade: a conversa cheia recusa, inclusive com registros ao mesmo tempo", async () => {
    const id = await criarConversa();
    const { getConversasStore } = await import("@/lib/proposta-ia/conversa/store");
    const { MAX_ANEXOS_POR_CONVERSA } = await import("@/lib/proposta-ia/conversa/tipos");
    const { registrarAnexo } = await import("@/lib/proposta-ia/conversa/anexos");
    const total = async () => (await getConversasStore().anexos(id)).length;
    for (let i = 0; i < MAX_ANEXOS_POR_CONVERSA - 1; i++) {
      await registrarAnexo({ conversaId: id, nome: `n${i}.txt`, bytes: Buffer.from("texto"), onde: { url: "x", blob: false }, quem: { email: ANA.email, nome: ANA.name } });
    }
    const baixar = vi.fn(async () => new Response("texto"));
    vi.stubGlobal("fetch", baixar);
    const juntos = await Promise.all(["a.txt", "b.txt", "c.txt"].map((n) => registrar(id, pedido(id, n))));
    expect(juntos.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await total()).toBe(MAX_ANEXOS_POR_CONVERSA);

    baixar.mockClear();
    const cheia = await registrar(id, pedido(id, "d.txt"));
    expect(cheia.status).toBe(409);
    expect((await cheia.json()).error).toBe(`A conversa já tem ${MAX_ANEXOS_POR_CONVERSA} anexos, o máximo.`);
    expect(baixar).not.toHaveBeenCalled();
    expect(await total()).toBe(MAX_ANEXOS_POR_CONVERSA);
  });
});

describe("anexos", () => {
  it("guarda qualquer tipo; PDF abre no navegador; HTML baixa como binário; o de outra conversa não sai por esta", async () => {
    const id = await criarConversa();
    const outra = await criarConversa();
    const pdf = (await (await enviarArquivo(id, "planta.pdf", Buffer.from("%PDF-1.4\n%%EOF\n"))).json()).anexo;
    const html = (await (await enviarArquivo(id, "pagina.html", "<html><script>alert(1)</script><p>Oi</p></html>")).json()).anexo;
    expect(pdf.leitura).toBe("pdf");
    expect(pdf).not.toHaveProperty("url");
    const { GET } = await import("@/app/api/proposta-ia/conversas/[id]/anexos/[anexoId]/route");
    const vPdf = await GET(new Request("http://x"), ctx({ id, anexoId: pdf.id }));
    expect(vPdf.headers.get("Content-Disposition")).toMatch(/^inline;/);
    expect(vPdf.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const vHtml = await GET(new Request("http://x"), ctx({ id, anexoId: html.id }));
    expect(vHtml.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(vHtml.headers.get("Content-Type")).toBe("application/octet-stream");
    expect((await GET(new Request("http://x"), ctx({ id: outra, anexoId: pdf.id }))).status).toBe(404);
  });

  it("registrar um envio direto: só o nosso armazenamento e a pasta desta conversa", async () => {
    const id = await criarConversa();
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/anexos/registrar/route");
    const fora = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ url: "https://exemplo.com/arquivo.pdf", nome: "a.pdf" }) }), ctx({ id }));
    expect(fora.status).toBe(422);
    const outraPasta = await POST(
      new Request("http://x", { method: "POST", body: JSON.stringify({ url: "https://abc.public.blob.vercel-storage.com/propostas/00000000-0000-4000-8000-000000000000/x.pdf", nome: "a.pdf" }) }),
      ctx({ id }),
    );
    expect(outraPasta.status).toBe(422);
  });

  it("o armazenamento de outra pessoa na mesma Vercel não passa pelo nosso", async () => {
    const { enderecoDaConversa } = await import("@/lib/proposta-ia/conversa/anexos");
    const id = "00000000-0000-4000-8000-000000000000";
    const url = (loja: string) => `https://${loja}.public.blob.vercel-storage.com/propostas/${id}/planta.pdf`;
    expect(enderecoDaConversa(url("lojagta123"), id), "sem token, nada passa").toBe(false);
    process.env.BLOB_READ_WRITE_TOKEN = "vercel_blob_rw_LojaGTA123_segredo";
    try {
      expect(enderecoDaConversa(url("lojagta123"), id)).toBe(true);
      expect(enderecoDaConversa(url("outraloja99"), id)).toBe(false);
      expect(enderecoDaConversa(url("x.lojagta123"), id)).toBe(false);
    } finally {
      delete process.env.BLOB_READ_WRITE_TOKEN;
    }
  });
});

describe("documento e cartões", () => {
  it("o documento só existe depois de redigido; o cartão de outra conversa não é encontrado", async () => {
    const id = await criarConversa();
    const { GET } = await import("@/app/api/proposta-ia/conversas/[id]/documento/route");
    expect((await GET(new Request("http://x"), ctx({ id }))).status).toBe(404);
    const { POST } = await import("@/app/api/proposta-ia/conversas/[id]/cartoes/[cartaoId]/route");
    const r = await POST(new Request("http://x", { method: "POST", body: JSON.stringify({ acao: "confirmar" }) }), ctx({ id, cartaoId: "00000000-0000-4000-8000-000000000000" }));
    expect(r.status).toBe(404);
  });
});
