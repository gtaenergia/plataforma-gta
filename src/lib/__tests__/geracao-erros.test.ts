import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Falha interna nas rotas que geram documento e planilha: vai para o log do
 * servidor, e a tela recebe um texto genérico, sem caminho de arquivo, nome de
 * biblioteca nem endereço (revisão de segurança de 22/12/2026). O que foi
 * escrito para a pessoa — a figura que não abre — continua chegando a ela.
 */

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => ({ falha: null as Error | null }));
const ANA = { id: "u1", email: "ana@gta.com", name: "Ana Souza", role: "admin", active: true };
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => ANA, getSessionUser: async () => ANA }));
const falhar = () => {
  throw h.falha;
};
vi.mock("@/lib/docx/generate", async (original) => ({ ...(await original<object>()), renderDocx: falhar }));
vi.mock("@/services/planilha/builders", async (original) => ({ ...(await original<object>()), construirPlanilha: falhar }));
vi.mock("@/lib/engenharia/quadro/planilha", async (original) => ({ ...(await original<object>()), planilhaQuadro: async () => falhar() }));
vi.mock("@/lib/engenharia/validacao", async (original) => ({ ...(await original<object>()), ferramentaValida: () => true }));
// Um serviço mínimo: o que importa aqui é o que acontece quando a montagem falha.
vi.mock("@/services/registry", async (original) => {
  const real = await original<typeof import("@/services/registry")>();
  const { z } = await import("zod");
  const teste = { key: "teste", label: "Teste", templateFile: "molde.docx", zodSchema: z.object({}).passthrough(), map: (data: unknown) => ({ data }) };
  return { ...real, getService: (chave: string) => (chave === "teste" ? teste : real.getService(chave)) };
});

const INTERNA = "ENOENT: no such file or directory, open '/var/task/src/services/molde-secreto.docx'";
let cwdOriginal: string;
let tmp: string;
let log: ReturnType<typeof vi.spyOn>;

beforeAll(() => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "geracao-erros-"));
  process.chdir(tmp);
  fs.writeFileSync("molde.docx", "molde");
});
afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  log = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => log.mockRestore());

const pedido = (corpo: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(corpo) });

async function orcamentoComProposta(): Promise<string> {
  const { getPropostaStore } = await import("@/lib/propostas/store");
  const { criarOrcamentoDaProposta } = await import("@/lib/orcamentos/da-proposta");
  const p = await getPropostaStore().create({ serviceKey: "teste", cliente: "Padaria Modelo", referencia: `GTA-2026-TESTE-${Math.floor(performance.now())}`, status: "gerada", manual: false, dados: {}, formGerado: {}, criadoPor: ANA.email });
  return (await criarOrcamentoDaProposta(p, ANA as never)).orcamento.id;
}

const ROTAS: [string, () => Promise<Response>][] = [
  ["gerar", async () => (await import("@/app/api/gerar/route")).POST(pedido({ serviceKey: "teste", formData: {} }))],
  ["planilha", async () => (await import("@/app/api/planilha/route")).POST(pedido({ serviceKey: "teste", data: {} }))],
  ["engenharia/quadro/planilha", async () => (await import("@/app/api/engenharia/quadro/planilha/route")).POST(pedido({ quadro: {} }))],
  [
    "orcamentos/[id]/gerar-docx",
    async () => (await import("@/app/api/orcamentos/[id]/gerar-docx/route")).POST(pedido({}), { params: Promise.resolve({ id: await orcamentoComProposta() }) }),
  ],
];

describe("falha interna ao gerar", () => {
  it.each(ROTAS)("%s: texto genérico para a tela, detalhe no log", async (_nome, chamar) => {
    h.falha = new Error(INTERNA);
    const res = await chamar();
    expect(res.status).toBe(500);
    const corpo = await res.text();
    expect(corpo).not.toMatch(/ENOENT|molde-secreto|var\/task/);
    expect(JSON.parse(corpo).error).toMatch(/^Não foi possível gerar /);
    expect(log.mock.calls.flat()).toContain(h.falha);
  });

  it.each([ROTAS[0], ROTAS[3]])("%s: a figura que não abre continua explicada", async (_nome, chamar) => {
    const { ErroDeFigura } = await import("@/lib/docx/figuras");
    h.falha = new ErroDeFigura("Não foi possível ler a imagem da figura 1 (“Quadro geral”).");
    const res = await chamar();
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe(h.falha.message);
  });
});

describe("a causa interna de uma figura que não abre", () => {
  const FIGURA = { id: "f1", tipo: "imagem" as const, anexoId: "a1", legenda: "Quadro geral" };
  async function falhaCom(causa: Error): Promise<Error> {
    const { aplicarFiguras, MARCADOR_FIGURAS } = await import("@/lib/docx/figuras");
    const { default: PizZip } = await import("pizzip");
    const zip = new PizZip();
    zip.file("word/document.xml", `<w:document><w:p><w:r><w:t>${MARCADOR_FIGURAS}</w:t></w:r></w:p></w:document>`);
    return aplicarFiguras(zip.generate({ type: "nodebuffer" }), [FIGURA] as never, async () => Promise.reject(causa)).then(
      () => new Error("montou"),
      (e: Error) => e,
    );
  }

  it("não aparece no texto; vai para o log", async () => {
    const causa = new Error(INTERNA);
    const e = await falhaCom(causa);
    expect(e.message).toContain("Quadro geral");
    expect(e.message).not.toMatch(/ENOENT|molde-secreto/);
    expect(log.mock.calls.flat()).toContain(causa);
  });

  it("o motivo escrito para a pessoa aparece", async () => {
    const { lerImagemDoAnexo } = await import("@/lib/proposta-ia/conversa/imagens");
    const causa = await lerImagemDoAnexo("proposta-que-nao-existe", "a1").then(() => new Error("leu"), (e: Error) => e);
    expect((await falhaCom(causa)).message).toContain("A imagem da figura não pertence a esta proposta.");
  });
});
