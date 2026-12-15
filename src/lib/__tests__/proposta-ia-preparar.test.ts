import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { COND_PADRAO } from "@/lib/condicoes-pagamento";
import { MODELO } from "@/lib/proposta-ia/config";
import { TIPOS_SERVICO } from "@/lib/proposta-ia/catalogo";
import { preparoSchema } from "@/lib/proposta-ia/estado";
import {
  COM_CAMPOS_DE_TEXTO,
  COM_CAMPOS_NUMERICOS,
  esquemaSolar,
  montarEntradaSolar,
  municipioDaBase,
  type LeituraSolar,
} from "@/lib/proposta-ia/preparo";
import { ESQUEMA_RESPOSTA } from "@/lib/proposta-ia/prompt";

/**
 * Serviço com configurador na proposta com IA: em vez de texto livre, prepara
 * o configurador (no Solar, lendo a fatura) e converte o rascunho no lugar.
 * Rotas de verdade, stores num diretório temporário; fingidas só a sessão e a
 * API da Anthropic.
 */

type Quem = { id: string; email: string; name: string; role: string };
const PAULO: Quem = { id: "u-paulo", email: "paulo@exemplo.com", name: "Paulo Souza", role: "member" };
let usuarioAtual: Quem | null = PAULO;
vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));

let proximas: (string | Error)[] = [];
const pedidos: Record<string, any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
vi.mock("@/lib/proposta-ia/servidor", async (original) => ({
  ...(await original<typeof import("@/lib/proposta-ia/servidor")>()),
  criarCliente: () => ({
    beta: {
      messages: {
        stream: (params: unknown) => {
          pedidos.push(JSON.parse(JSON.stringify(params)));
          const r = proximas.shift();
          if (r instanceof Error) throw r;
          return {
            finalMessage: async () => ({
              id: "m", type: "message", role: "assistant", model: MODELO, stop_reason: "end_turn",
              usage: { input_tokens: 3000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
              content: [{ type: "text", text: r ?? "" }],
            }),
          };
        },
      },
    },
  }),
}));

const FATURA = { fileId: "file_fatura", nome: "fatura-outubro.pdf", tipo: "pdf" as const, mediaType: "application/pdf", tamanho: 210000, enviadoEm: "2026-12-15T10:00:00Z" };

const FORM_SOLAR = {
  clienteNome: "Residência Família Moreira",
  cidadeUf: "Goiânia/GO",
  localAtividade: "",
  engenheiroResponsavel: "",
  tipoServico: "Energia solar fotovoltaica",
  valorTotal: 0,
  cond: { modo: "parcelas", parcelas: [{ pct: "100", texto: "na contratação" }] },
  prazoExecucao: "",
  validadeDias: 20,
  dataEmissao: "2026-12-15",
  referenciaSeq: 1,
  descricao: "Telhado colonial. Prever 20% a mais de consumo por causa de ar-condicionado novo.",
  anexos: [FATURA],
};

/** Onze meses lidos (falta março), a fatura de outra cidade. */
const LEITURA: LeituraSolar = {
  consumoMensal: [
    { mes: 1, kwh: 280 }, { mes: 2, kwh: 270 }, { mes: 4, kwh: 250 }, { mes: 5, kwh: 240 }, { mes: 6, kwh: 230 },
    { mes: 7, kwh: 235 }, { mes: 8, kwh: 245 }, { mes: 9, kwh: 260 }, { mes: 10, kwh: 275 }, { mes: 11, kwh: 285 }, { mes: 12, kwh: 300 },
  ],
  municipio: "Ibema",
  uf: "PR",
  tipoConexao: "mono",
  distribuidora: "Copel-DIS",
  subgrupo: "B1",
  tarifaEnergia: 0.8912,
  margemSeguranca: 20,
  tipoTelhado: "Colonial",
  valorKit: 0,
  potenciaModulo: 0,
  tipoInversor: "",
  observacoes: ["A cidade do formulário (Goiânia/GO) é diferente do endereço da instalação na fatura (Ibema/PR)."],
};

const json = (url: string, corpo: unknown) =>
  new Request(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let preparar: typeof import("@/app/api/proposta-ia/preparar/route");
let redigir: typeof import("@/app/api/proposta-ia/redigir/route");
let alterar: typeof import("@/app/api/proposta-ia/[id]/alterar/route");
let store: ReturnType<typeof import("@/lib/propostas/store").getPropostaStore>;
let cwdOriginal: string;
let tmp: string;

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proposta-ia-preparar-"));
  const molde = "src/services/_shared/template-servicos.docx";
  fs.mkdirSync(path.join(tmp, path.dirname(molde)), { recursive: true });
  fs.copyFileSync(path.join(cwdOriginal, molde), path.join(tmp, molde));
  process.chdir(tmp);
  preparar = await import("@/app/api/proposta-ia/preparar/route");
  redigir = await import("@/app/api/proposta-ia/redigir/route");
  alterar = await import("@/app/api/proposta-ia/[id]/alterar/route");
  store = (await import("@/lib/propostas/store")).getPropostaStore();
});

beforeEach(() => {
  process.env.ANTHROPIC_API_KEY = "chave-de-teste";
  proximas = [];
  pedidos.length = 0;
  usuarioAtual = PAULO;
});

afterAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Uma proposta com IA de serviço com configurador, como as criadas antes desta correção. */
async function propostaIaAntiga(tipoServico: string, extra: Record<string, unknown> = {}, status: "rascunho" | "gerada" = "rascunho") {
  return store.create({
    serviceKey: "proposta-ia",
    cliente: FORM_SOLAR.clienteNome,
    referencia: "SOLAR-MOREIRA-005-2026",
    status,
    manual: false,
    criadoPor: PAULO.email,
    dados: {
      ...FORM_SOLAR,
      tipoServico,
      engenheiroResponsavel: "Ana Beatriz Lima",
      valorTotal: 10,
      prazoExecucao: "0",
      rascunho: {
        titulo: "PROPOSTA — ENERGIA SOLAR",
        objeto: "Sistema fotovoltaico de cerca de 2,5 kWp.",
        itens: [{ descricao: "Sistema fotovoltaico", valor: 10, condicao: "" }],
        observacoes: [],
        prazoExecucao: "0",
      },
      conversa: [],
      etapa: "revisao",
      ...extra,
    },
  });
}

describe("Leitura da fatura → entrada do configurador Solar", () => {
  it("acha o município na base de irradiação sem depender de acento ou caixa", () => {
    expect(municipioDaBase("Goiânia", "GO")).toBe("GOIANIA - GO");
    expect(municipioDaBase("ibema", "pr")).toBe("IBEMA - PR");
    expect(municipioDaBase("Cidade Que Não Existe", "GO")).toBe("");
  });

  it("põe cada mês no lugar do calendário e completa o que falta com a média, avisando", () => {
    const f = preparoSchema.parse(FORM_SOLAR);
    const { dados, resumo } = montarEntradaSolar(f, LEITURA);
    expect(dados.consumo).toHaveLength(12);
    expect(dados.consumo[0]).toBe("280");
    expect(dados.consumo[3]).toBe("250");
    // Março faltou: entra a média dos onze lidos.
    const media = Math.round(LEITURA.consumoMensal.reduce((s, c) => s + c.kwh, 0) / 11);
    expect(dados.consumo[2]).toBe(String(media));
    expect(resumo.estimados).toEqual([2]);
    expect(resumo.observacoes.some((o) => o.includes("março") && o.includes(String(media)))).toBe(true);
    expect(dados.municipio).toBe("IBEMA - PR");
    expect(dados.tarifaEnergia).toBe("0,8912");
    expect(dados).toMatchObject({ margemSeguranca: 20, tipoConexao: "mono", distribuidora: "Copel-DIS", subgrupo: "B1", tipoTelhado: "Colonial" });
    // O que não foi informado fica fora: vale o padrão do configurador.
    expect(dados).not.toHaveProperty("kit");
    expect(dados).not.toHaveProperty("potenciaPainel");
    expect(dados).not.toHaveProperty("tipoInversor");
  });

  it("sem município na fatura usa o do formulário; distribuidora e telhado fora da lista são descartados", () => {
    const f = preparoSchema.parse(FORM_SOLAR);
    const { dados, resumo } = montarEntradaSolar(f, { ...LEITURA, municipio: "", uf: "", distribuidora: "Inventada", tipoTelhado: "Palha", tarifaEnergia: 0 });
    expect(dados.municipio).toBe("GOIANIA - GO");
    expect(dados).not.toHaveProperty("distribuidora");
    expect(dados).not.toHaveProperty("tipoTelhado");
    expect(dados).not.toHaveProperty("tarifaEnergia");
    expect(resumo.tarifaEnergia).toBe(0);
  });

  it("nada lido: consumo em branco e o aviso para preencher", () => {
    const f = preparoSchema.parse(FORM_SOLAR);
    const { dados, resumo } = montarEntradaSolar(f, { ...LEITURA, consumoMensal: [], municipio: "Atlântida", uf: "XX" });
    expect(dados.consumo).toEqual(Array(12).fill(""));
    expect(dados).not.toHaveProperty("municipio");
    expect(resumo.observacoes.some((o) => o.includes("Nenhum consumo"))).toBe(true);
    expect(resumo.observacoes.some((o) => o.includes("Atlântida/XX"))).toBe(true);
  });

  it("todo configurador do catálogo tem o formato dos campos definido", () => {
    const comConfigurador = TIPOS_SERVICO.flatMap((t) => (t.configurador ? [t.configurador] : []));
    expect([...COM_CAMPOS_NUMERICOS, ...COM_CAMPOS_DE_TEXTO].sort()).toEqual([...comConfigurador].sort());
  });

  it("os esquemas de resposta seguem as regras da API: objetos fechados e todos os campos obrigatórios", () => {
    const conferir = (s: Record<string, any>, onde: string) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (s.type === "object") {
        expect(s.additionalProperties, onde).toBe(false);
        expect([...s.required].sort(), onde).toEqual(Object.keys(s.properties).sort());
        for (const [k, v] of Object.entries(s.properties)) conferir(v as Record<string, unknown>, `${onde}.${k}`);
      }
      if (s.type === "array") conferir(s.items, `${onde}[]`);
      for (const proibido of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) expect(s[proibido], `${onde}.${proibido}`).toBeUndefined();
    };
    conferir(esquemaSolar(), "solar");
    conferir(ESQUEMA_RESPOSTA as unknown as Record<string, unknown>, "redacao");
  });
});

describe("Proposta com IA — serviço com configurador", () => {
  it("Solar: lê a fatura com o modelo e abre o configurador já com consumo, município, tarifa e o padrão da plataforma", async () => {
    proximas = [JSON.stringify(LEITURA)];
    const res = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: FORM_SOLAR }));
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.proposta.serviceKey).toBe("solar");
    expect(corpo.destino).toBe(`/nova/solar?proposta=${corpo.proposta.id}`);
    expect(corpo.proposta.referencia).toMatch(/^GTA-\d{4}-.*-SOLAR-\d{3}$/);
    const dados = corpo.proposta.dados;
    expect(dados).toMatchObject({ clienteNome: FORM_SOLAR.clienteNome, cidadeUf: "Goiânia/GO", municipio: "IBEMA - PR", margemSeguranca: 20, tarifaEnergia: "0,8912" });
    expect(typeof dados.referenciaSeq).toBe("number");
    expect(dados.consumo).toHaveLength(12);
    // O padrão vigente do Solar vai junto: reaberto, o configurador não o semeia.
    for (const k of ["fator", "viagens", "eficiencia", "overloadDesejado"]) expect(typeof dados[k]).toBe("number");
    // Sem prazo informado, fica o do configurador.
    expect(dados).not.toHaveProperty("prazoExecucao");
    expect(corpo.resumo.estimados).toEqual([2]);

    expect(pedidos).toHaveLength(1);
    const p = pedidos[0];
    expect(p.model).toBe(MODELO);
    expect(p.fallbacks).toBe("default");
    expect(p.output_config.format.type).toBe("json_schema");
    expect(p.output_config.format.schema.properties.distribuidora.enum).toContain("Copel-DIS");
    const blocos = p.messages[0].content;
    expect(blocos[0]).toMatchObject({ type: "document", source: { type: "file", file_id: "file_fatura" } });
    expect(blocos.at(-1).text).toContain("ar-condicionado");
  });

  it("converte no lugar a proposta com IA que já existia: mesmo registro, vínculo com o CRM mantido", async () => {
    const antiga = await propostaIaAntiga("Energia solar fotovoltaica", { negociacaoId: "neg-solar-1" });
    proximas = [JSON.stringify(LEITURA)];
    const res = await preparar.POST(json("/api/proposta-ia/preparar", { propostaId: antiga.id, formulario: { ...FORM_SOLAR, prazoExecucao: "0" } }));
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.proposta.id).toBe(antiga.id);
    const salva = await store.get(antiga.id);
    expect(salva?.serviceKey).toBe("solar");
    expect(salva?.status).toBe("rascunho");
    expect(salva?.dados.negociacaoId).toBe("neg-solar-1");
    // O texto livre e a conversa não seguem: o documento sai do configurador.
    expect(salva?.dados).not.toHaveProperty("rascunho");
    expect(salva?.dados).not.toHaveProperty("valorTotal");
    // O prazo "0" da proposta antiga não segue: fica o padrão do configurador.
    expect(salva?.dados).not.toHaveProperty("prazoExecucao");
  });

  it("uma proposta já gerada fica no histórico; o configurador abre um rascunho novo", async () => {
    const gerada = await propostaIaAntiga("Energia solar fotovoltaica", {}, "gerada");
    const res = await preparar.POST(json("/api/proposta-ia/preparar", { propostaId: gerada.id, formulario: { ...FORM_SOLAR, anexos: [], descricao: "" } }));
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.proposta.id).not.toBe(gerada.id);
    expect((await store.get(gerada.id))?.serviceKey).toBe("proposta-ia");
    // Sem fatura nem descrição, nada a ler: nenhum pedido ao modelo.
    expect(pedidos).toHaveLength(0);
    expect(corpo.resumo).toBeNull();
  });

  it("outros configuradores abrem com os dados do cliente, sem chamar o modelo e no formato de campo de cada tela", async () => {
    const spda = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: { ...FORM_SOLAR, tipoServico: "SPDA e gerenciamento de risco", localAtividade: "Galpão 2", prazoExecucao: "30 dias" } }));
    expect(spda.status).toBe(200);
    const a = await spda.json();
    expect(a.destino).toMatch(/^\/nova\/spda\?proposta=/);
    expect(a.proposta.dados).toMatchObject({ localAtividade: "Galpão 2", prazoExecucao: "30 dias", validadeDias: 20 });
    expect(typeof a.proposta.dados.referenciaSeq).toBe("number");
    expect(a.proposta.dados).not.toHaveProperty("consumo");
    // Condição de pagamento escolhida segue; a padrão fica com a do configurador.
    expect(a.proposta.dados.cond).toEqual(FORM_SOLAR.cond);
    const padrao = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: { ...FORM_SOLAR, tipoServico: "Projeto elétrico de baixa tensão", cond: COND_PADRAO } }));
    expect((await padrao.json()).proposta.dados).not.toHaveProperty("cond");

    const mdo = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: { ...FORM_SOLAR, tipoServico: "Fornecimento de mão de obra" } }));
    const b = await mdo.json();
    expect(b.proposta.serviceKey).toBe("mao-de-obra");
    expect(b.proposta.dados.validadeDias).toBe("20");
    expect(typeof b.proposta.dados.referenciaSeq).toBe("string");
    expect(pedidos).toHaveLength(0);
  });

  it("tipo sem configurador não passa por aqui", async () => {
    const res = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: { ...FORM_SOLAR, tipoServico: "Inspeção termográfica" } }));
    expect(res.status).toBe(422);
  });

  it("leitura fora do formato duas vezes: erro claro e nada gravado", async () => {
    const antes = (await store.list()).length;
    proximas = ["não é json", "{}"];
    const res = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: FORM_SOLAR }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/fatura/);
    expect(pedidos).toHaveLength(2);
    expect((await store.list()).length).toBe(antes);
  });

  it("anexo que já saiu da API (90 dias): lê só a descrição e avisa para anexar de novo", async () => {
    const expirado = Anthropic.APIError.generate(404, { type: "error", error: { type: "not_found_error", message: "File not found" } }, "File not found", new Headers());
    proximas = [expirado, JSON.stringify({ ...LEITURA, consumoMensal: [], municipio: "", uf: "" })];
    const res = await preparar.POST(json("/api/proposta-ia/preparar", { formulario: FORM_SOLAR }));
    expect(res.status).toBe(200);
    const corpo = await res.json();
    expect(corpo.resumo.observacoes[0]).toMatch(/anexe-a de novo/);
    expect(pedidos).toHaveLength(2);
    // A segunda tentativa vai sem o bloco do arquivo, só com o texto.
    expect(pedidos[1].messages[0].content.map((b: { type: string }) => b.type)).toEqual(["text"]);
  });

  it("redigir e alterar recusam serviço com configurador, sem chamar o modelo", async () => {
    const r = await redigir.POST(json("/api/proposta-ia/redigir", { formulario: { ...FORM_SOLAR, engenheiroResponsavel: "Ana Beatriz Lima", valorTotal: 25000, prazoExecucao: "45 dias" } }));
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/configurador/);

    const antiga = await propostaIaAntiga("Energia solar fotovoltaica");
    const a = await alterar.POST(json(`/api/proposta-ia/${antiga.id}/alterar`, { pedido: "Inclua o gráfico de geração." }), ctx(antiga.id));
    expect(a.status).toBe(409);
    expect(pedidos).toHaveLength(0);
  });
});
