import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import PizZip from "pizzip";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MODELO } from "@/lib/proposta-ia/config";
import { montarFormData, type DadosPropostaIa, type Rascunho } from "@/lib/proposta-ia/estado";

/**
 * A proposta com IA pelas ROTAS de verdade (stores num diretório temporário;
 * fingidas só a sessão e a API da Anthropic): redigir, ver a prévia, pedir
 * alteração e gerar pelo /api/gerar, como qualquer proposta.
 */

type Quem = { id: string; email: string; name: string; role: string };
const PAULO: Quem = { id: "u-paulo", email: "paulo@exemplo.com", name: "Paulo Souza", role: "member" };
let usuarioAtual: Quem | null = PAULO;
vi.mock("@/lib/session", () => ({
  getCurrentUser: async () => usuarioAtual,
  getSessionUser: async () => usuarioAtual,
  requirePageUser: async () => usuarioAtual,
}));

/** O que a API "responde" a cada pedido: um texto, ou um erro a lançar. */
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
              usage: { input_tokens: 1200, output_tokens: 400, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
              content: [{ type: "text", text: r ?? "" }],
            }),
          };
        },
      },
    },
  }),
}));

const RASCUNHO: Rascunho = {
  titulo: "PROPOSTA TÉCNICA E COMERCIAL — INSPEÇÃO TERMOGRÁFICA",
  objeto: "Inspeção termográfica dos quadros elétricos, com emissão de relatório técnico.",
  itens: [{ descricao: "Inspeção termográfica com relatório técnico", valor: 4800, condicao: "50% na contratação e 50% na entrega" }],
  observacoes: ["Serviços conforme normas técnicas vigentes."],
  prazoExecucao: "10 dias após a vistoria",
};
const resposta = (r: Rascunho, mensagem = "Proposta redigida.") => JSON.stringify({ mensagem, proposta: r });

const FORMULARIO = {
  clienteNome: "Condomínio Jardim das Flores",
  cidadeUf: "Goiânia/GO",
  localAtividade: "",
  engenheiroResponsavel: "Ana Beatriz Lima",
  tipoServico: "Inspeção termográfica",
  valorTotal: 4800,
  cond: { modo: "parcelas", parcelas: [{ pct: "50", texto: "na contratação" }, { pct: "50", texto: "na entrega" }] },
  prazoExecucao: "10 dias após a vistoria",
  validadeDias: 20,
  dataEmissao: "2026-12-15",
  referenciaSeq: 7,
  descricao: "Inspeção termográfica dos quadros elétricos do condomínio, com relatório de pontos quentes.",
  anexos: [],
};

const json = (url: string, corpo: unknown) =>
  new Request(`http://localhost${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const erroDaApi = (status: number, tipo: string, mensagem: string) =>
  Anthropic.APIError.generate(status, { type: "error", error: { type: tipo, message: mensagem } }, mensagem, new Headers());

let redigir: typeof import("@/app/api/proposta-ia/redigir/route");
let alterar: typeof import("@/app/api/proposta-ia/[id]/alterar/route");
let previa: typeof import("@/app/api/proposta-ia/[id]/previa/route");
let gerar: typeof import("@/app/api/gerar/route");
let cwdOriginal: string;
let tmp: string;

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "proposta-ia-rotas-"));
  // As rotas leem o molde a partir do diretório atual: leva-se uma cópia junto.
  const molde = "src/services/_shared/template-servicos.docx";
  fs.mkdirSync(path.join(tmp, path.dirname(molde)), { recursive: true });
  fs.copyFileSync(path.join(cwdOriginal, molde), path.join(tmp, molde));
  process.chdir(tmp);
  redigir = await import("@/app/api/proposta-ia/redigir/route");
  alterar = await import("@/app/api/proposta-ia/[id]/alterar/route");
  previa = await import("@/app/api/proposta-ia/[id]/previa/route");
  gerar = await import("@/app/api/gerar/route");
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

describe("Proposta com IA — rotas", () => {
  it("sem sessão, nada; sem a chave da API, desligada e nenhum pedido sai", async () => {
    usuarioAtual = null;
    expect((await redigir.POST(json("/api/proposta-ia/redigir", { formulario: FORMULARIO }))).status).toBe(401);
    usuarioAtual = PAULO;
    delete process.env.ANTHROPIC_API_KEY;
    expect((await redigir.POST(json("/api/proposta-ia/redigir", { formulario: FORMULARIO }))).status).toBe(503);
    expect(pedidos).toHaveLength(0);
  });

  it("formulário incompleto é recusado antes de qualquer pedido à API", async () => {
    const res = await redigir.POST(json("/api/proposta-ia/redigir", { formulario: { ...FORMULARIO, valorTotal: 0 } }));
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("Informe o valor da proposta");
    expect(pedidos).toHaveLength(0);
  });

  it("falha da API não grava nada e diz o que houve", async () => {
    proximas = [erroDaApi(402, "billing_error", "sem crédito")];
    const res = await redigir.POST(json("/api/proposta-ia/redigir", { formulario: FORMULARIO }));
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("créditos");
    expect(fs.existsSync(path.join(tmp, "data", "propostas.json")) ? JSON.parse(fs.readFileSync(path.join(tmp, "data", "propostas.json"), "utf8")) : []).toEqual([]);
  });

  it("redige, mostra a prévia, altera com aviso de valor e gera pelo fluxo normal", async () => {
    // 1. Redação: a proposta nasce como rascunho, com a referência do tipo de serviço.
    proximas = [resposta(RASCUNHO)];
    const r1 = await redigir.POST(json("/api/proposta-ia/redigir", { formulario: FORMULARIO }));
    expect(r1.status).toBe(200);
    const { proposta } = await r1.json();
    expect(proposta).toMatchObject({ serviceKey: "proposta-ia", status: "rascunho", cliente: FORMULARIO.clienteNome });
    expect(proposta.referencia).toMatch(/-TERMO-007$/);
    expect(proposta.dados.conversa).toHaveLength(1);

    // 2. Prévia: o .docx do texto atual, sem mudar o status.
    const r2 = await previa.GET(new Request(`http://localhost/api/proposta-ia/${proposta.id}/previa`), ctx(proposta.id));
    expect(r2.status).toBe(200);
    expect(r2.headers.get("Content-Type")).toContain("wordprocessingml");
    const xml = new PizZip(Buffer.from(await r2.arrayBuffer())).file("word/document.xml")!.asText();
    expect(xml).toContain("Ana Beatriz Lima");

    // 3. Alteração que muda o valor: a resposta avisa de quanto para quanto.
    const novo = { ...RASCUNHO, itens: [{ ...RASCUNHO.itens[0], valor: 5200 }] };
    proximas = [resposta(novo, "Valor e escopo atualizados.")];
    const r3 = await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: "O total passa a ser R$ 5.200,00." }), ctx(proposta.id));
    expect(r3.status).toBe(200);
    const alterada = await r3.json();
    expect(alterada.mensagem).toContain("O valor total mudou de R$ 4.800,00 para R$ 5.200,00.");
    expect(alterada.proposta.dados.conversa.map((m: { papel: string }) => m.papel)).toEqual(["plataforma", "pessoa", "plataforma"]);
    // O histórico volta ao modelo como texto: o pedido de alteração tem 3 mensagens.
    expect(pedidos.at(-1)!.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "user"]);

    // 4. "Está bom assim": o /api/gerar de sempre marca como gerada e guarda o formData.
    const formData = montarFormData(alterada.proposta.dados as DadosPropostaIa);
    const r4 = await gerar.POST(json("/api/gerar", { serviceKey: "proposta-ia", formData, propostaId: proposta.id }));
    expect(r4.status).toBe(200);
    const gravadas = JSON.parse(fs.readFileSync(path.join(tmp, "data", "propostas.json"), "utf8"));
    const final = gravadas.find((p: { id: string }) => p.id === proposta.id);
    expect(final.status).toBe("gerada");
    expect(final.formGerado.itens[0].valor).toBe("5.200,00");
    expect(final.dados.conversa).toHaveLength(3); // a conversa continua guardada para reabrir

    // 5. Pedido vazio não vai à API.
    const antes = pedidos.length;
    const r5 = await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: " " }), ctx(proposta.id));
    expect(r5.status).toBe(422);
    expect(pedidos.length).toBe(antes);
  });

  it("pedido do CRM: a tarefa abre a proposta com IA e o valor gerado volta à negociação", async () => {
    const { getNegociacaoStore } = await import("@/lib/crm/negociacoes-store");
    const { getTaskStore } = await import("@/lib/tasks/store");
    const montar = await import("@/app/api/crm/montar-proposta/route");

    // O comercial estimou R$ 3.000 e pediu a proposta a Paulo.
    const neg = await getNegociacaoStore().create({
      nome: "Termografia do condomínio", funilId: "f", etapaId: "e", valor: 3000,
      empresaId: "", empresaNome: FORMULARIO.clienteNome, contatoIds: [],
      responsavel: "comercial@exemplo.com", responsavelNome: "Comercial", fonteId: "", fonteNome: "",
      situacao: "aberta", motivoPerdaId: "", motivoPerdaNome: "", previsao: "", qualificacao: 0,
      produtos: [], campos: {}, anotacoes: [], fechadoEm: "", fechadoPor: "", criadoPor: "comercial@exemplo.com",
    } as Parameters<ReturnType<typeof getNegociacaoStore>["create"]>[0]);
    const tarefa = await getTaskStore().create({
      titulo: "Proposta: Termografia", descricao: "", cliente: FORMULARIO.clienteNome, categoria: "Orçamentos", tipoDemanda: "",
      demandante: "comercial", responsavel: PAULO.email, status: "afazer", prioridade: "media", prazo: "", prazoComercial: "",
      prazoOperacional: "", horaComercial: "", horaOperacional: "", estimativaMin: 0,
      negociacaoId: neg.id, serviceKey: "proposta-ia", criadoPor: "comercial@exemplo.com",
    } as Parameters<ReturnType<typeof getTaskStore>["create"]>[0]);

    // "Montar proposta" na tarefa: nasce o rascunho vazio com o elo, aberto no formulário da IA.
    const r1 = await montar.POST(json("/api/crm/montar-proposta", { tarefaId: tarefa.id }));
    expect(r1.status).toBe(201);
    const { destino } = await r1.json();
    expect(destino).toMatch(/^\/nova\/proposta-ia\?proposta=/);
    const propostaId = destino.split("=")[1];

    // Redigir sobre esse rascunho mantém o elo com a negociação.
    proximas = [resposta(RASCUNHO)];
    const r2 = await redigir.POST(json("/api/proposta-ia/redigir", { propostaId, formulario: FORMULARIO }));
    expect(r2.status).toBe(200);
    const { proposta } = await r2.json();
    expect(proposta.id).toBe(propostaId);
    expect(proposta.dados.negociacaoId).toBe(neg.id);

    // Gerar devolve ao comercial o valor do documento, como nos configuradores.
    const formData = montarFormData(proposta.dados as DadosPropostaIa);
    expect((await gerar.POST(json("/api/gerar", { serviceKey: "proposta-ia", formData, propostaId }))).status).toBe(200);
    const depois = await getNegociacaoStore().get(neg.id);
    expect(depois!.valor).toBe(4800);
    expect(depois!.anotacoes.map((a) => a.texto).join("\n")).toContain(proposta.referencia);
  });

  it("anexo vencido no serviço: a alteração segue sem os arquivos e mantém a conversa", async () => {
    const anexo = { fileId: "file_vencido", nome: "planta-baixa.pdf", tipo: "pdf", mediaType: "application/pdf", tamanho: 1000, enviadoEm: "2026-09-01T10:00:00.000Z" };
    proximas = [resposta(RASCUNHO)];
    const r1 = await redigir.POST(json("/api/proposta-ia/redigir", { formulario: { ...FORMULARIO, anexos: [anexo] } }));
    const { proposta } = await r1.json();
    expect(pedidos.at(-1)!.messages[0].content[0]).toMatchObject({ type: "document", source: { file_id: "file_vencido" } });

    proximas = [erroDaApi(404, "not_found_error", "File not found"), resposta({ ...RASCUNHO, prazoExecucao: "15 dias após a vistoria" })];
    const r2 = await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: "Prazo de 15 dias após a vistoria." }), ctx(proposta.id));
    expect(r2.status).toBe(200);
    const { proposta: alterada } = await r2.json();
    expect(alterada.dados.rascunho.prazoExecucao).toBe("15 dias após a vistoria");
    expect(alterada.dados.conversa).toHaveLength(3);
    // A segunda tentativa vai só com texto, mas o nome do anexo continua no formulário.
    const primeira = pedidos.at(-1)!.messages[0].content;
    expect(primeira.map((b: { type: string }) => b.type)).toEqual(["text"]);
    expect(primeira[0].text).toContain("planta-baixa.pdf");
  });

  it("pedido de alteração com arquivo: o arquivo vai junto e volta no histórico dos pedidos seguintes", async () => {
    const foto = { fileId: "file_quadro", nome: "foto-quadro.jpg", tipo: "imagem", mediaType: "image/jpeg", tamanho: 90000, enviadoEm: "2026-12-15T10:00:00.000Z" };
    proximas = [resposta(RASCUNHO)];
    const { proposta } = await (await redigir.POST(json("/api/proposta-ia/redigir", { formulario: FORMULARIO }))).json();

    proximas = [resposta({ ...RASCUNHO, observacoes: [...RASCUNHO.observacoes, "Inclui o quadro QD-3."] })];
    const r1 = await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: "Inclua o quadro da foto.", anexos: [foto] }), ctx(proposta.id));
    expect(r1.status).toBe(200);
    const ultimo = pedidos.at(-1)!.messages.at(-1);
    expect(ultimo.content[0]).toMatchObject({ type: "image", source: { type: "file", file_id: "file_quadro" } });
    expect(ultimo.content.at(-1).text).toContain("foto-quadro.jpg");
    const { proposta: alterada } = await r1.json();
    expect(alterada.dados.conversa[1]).toMatchObject({ papel: "pessoa", anexos: [{ fileId: "file_quadro" }] });

    // No pedido seguinte, o arquivo continua no histórico; o pedido novo, sem arquivo, vai como texto.
    proximas = [resposta(RASCUNHO)];
    await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: "Tire a última observação." }), ctx(proposta.id));
    const msgs = pedidos.at(-1)!.messages;
    expect(msgs[2].content[0]).toMatchObject({ type: "image", source: { file_id: "file_quadro" } });
    expect(typeof msgs.at(-1).content).toBe("string");
  });

  it("anexo vencido com arquivo novo no pedido: os antigos saem, o novo vai", async () => {
    const antigo = { fileId: "file_antigo", nome: "planta.pdf", tipo: "pdf", mediaType: "application/pdf", tamanho: 1000, enviadoEm: "2026-09-01T10:00:00.000Z" };
    const novo = { fileId: "file_novo", nome: "planta-revisada.pdf", tipo: "pdf", mediaType: "application/pdf", tamanho: 1000, enviadoEm: "2026-12-15T10:00:00.000Z" };
    proximas = [resposta(RASCUNHO)];
    const { proposta } = await (await redigir.POST(json("/api/proposta-ia/redigir", { formulario: { ...FORMULARIO, anexos: [antigo] } }))).json();
    proximas = [erroDaApi(404, "not_found_error", "File not found"), resposta(RASCUNHO)];
    const r = await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: "Use a planta revisada.", anexos: [novo] }), ctx(proposta.id));
    expect(r.status).toBe(200);
    const msgs = pedidos.at(-1)!.messages;
    expect(msgs[0].content.map((b: { type: string }) => b.type)).toEqual(["text"]);
    expect(msgs.at(-1).content[0]).toMatchObject({ type: "document", source: { file_id: "file_novo" } });
  });

  it("anexos acima do limite da proposta são recusados antes de chamar a API", async () => {
    const arquivo = (i: number) => ({ fileId: `file_${i}`, nome: `foto-${i}.jpg`, tipo: "imagem", mediaType: "image/jpeg", tamanho: 1000, enviadoEm: "2026-12-15T10:00:00.000Z" });
    proximas = [resposta(RASCUNHO)];
    const { proposta } = await (await redigir.POST(json("/api/proposta-ia/redigir", { formulario: { ...FORMULARIO, anexos: [1, 2, 3, 4, 5, 6, 7, 8].map(arquivo) } }))).json();
    const antes = pedidos.length;
    const r = await alterar.POST(json(`/api/proposta-ia/${proposta.id}/alterar`, { pedido: "Veja as fotos novas.", anexos: [9, 10, 11].map(arquivo) }), ctx(proposta.id));
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatch(/Ainda cabem 2/);
    expect(pedidos.length).toBe(antes);
  });

  it("alteração em proposta de outro serviço ou inexistente dá 404", async () => {
    const res = await alterar.POST(json("/api/proposta-ia/nao-existe/alterar", { pedido: "Mudar o prazo." }), ctx("nao-existe"));
    expect(res.status).toBe(404);
  });
});
