import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { abreNoNavegador, ehImagem, podeExcluirAnexo, tamanhoLegivel } from "@/lib/tasks/anexos";

/**
 * Anexos das tarefas (pedido do dono, 15/12/2026): qualquer pessoa da equipe
 * anexa; o arquivo é conferido pelo conteúdo; o endereço dele nunca sai do
 * servidor; exclui quem enviou ou um administrador; e a tarefa excluída leva
 * os anexos junto.
 */

type Quem = { id: string; email: string; name: string; role: "admin" | "member" };
const ANA: Quem = { id: "u-ana", email: "ana@gta.com", name: "Ana Souza", role: "member" };
const BRUNO: Quem = { id: "u-bruno", email: "bruno@gta.com", name: "Bruno Lima", role: "member" };
const ADMIN: Quem = { id: "u-adm", email: "admin@gta.com", name: "Administrador", role: "admin" };
const h = vi.hoisted(() => ({ usuario: null as unknown }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.usuario }));

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n");
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const DOCX = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]);

let cwdOriginal: string;
let tmp: string;
let tarefaId: string;

function envio(nome: string, bytes: Buffer): Request {
  const corpo = new FormData();
  corpo.append("arquivo", new File([new Uint8Array(bytes)], nome));
  return new Request(`http://x/api/tarefas/${tarefaId}/anexos`, { method: "POST", body: corpo });
}
const ctxTarefa = (id = tarefaId) => ({ params: Promise.resolve({ id }) });
const ctxAnexo = (anexoId: string, id = tarefaId) => ({ params: Promise.resolve({ id, anexoId }) });

async function rotas() {
  return {
    lista: await import("@/app/api/tarefas/[id]/anexos/route"),
    anexo: await import("@/app/api/tarefas/[id]/anexos/[anexoId]/route"),
    tarefa: await import("@/app/api/tarefas/[id]/route"),
    tarefas: await import("@/app/api/tarefas/route"),
  };
}

beforeAll(async () => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tarefas-anexos-"));
  process.chdir(tmp);
  delete process.env.BLOB_READ_WRITE_TOKEN;
  const { getTaskStore } = await import("@/lib/tasks/store");
  const t = await getTaskStore().create({
    titulo: "Projeto de SPDA — Galpão Norte", descricao: "", cliente: "Galpão Norte", categoria: "Projetos", tipoDemanda: "",
    demandante: "operacional", responsavel: ANA.email, status: "andamento", prioridade: "media", prazo: "", prazoComercial: "",
    prazoOperacional: "", horaComercial: "", horaOperacional: "", estimativaMin: 0, negociacaoId: "", serviceKey: "", criadoPor: ANA.email,
  } as Parameters<ReturnType<typeof getTaskStore>["create"]>[0]);
  tarefaId = t.id;
});
afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("regras", () => {
  it("exclui quem enviou ou um administrador", () => {
    expect(podeExcluirAnexo({ enviadoPor: "Ana@GTA.com " }, { email: "ana@gta.com", admin: false })).toBe(true);
    expect(podeExcluirAnexo({ enviadoPor: "ana@gta.com" }, { email: "bruno@gta.com", admin: false })).toBe(false);
    expect(podeExcluirAnexo({ enviadoPor: "ana@gta.com" }, { email: "admin@gta.com", admin: true })).toBe(true);
  });
  it("foto em miniatura; PDF e foto abrem no navegador; tamanho legível", () => {
    expect(ehImagem("Quadro.JPG")).toBe(true);
    expect(ehImagem("planta.pdf")).toBe(false);
    expect(abreNoNavegador("planta.pdf")).toBe(true);
    expect(abreNoNavegador("planta.dwg")).toBe(false);
    expect(tamanhoLegivel(340 * 1024)).toBe("340 KB");
    expect(tamanhoLegivel(1.25 * 1024 * 1024)).toBe("1,3 MB");
    expect(tamanhoLegivel(10)).toBe("1 KB");
  });
});

describe("rotas", () => {
  it("sem sessão: 401", async () => {
    h.usuario = null;
    const { lista } = await rotas();
    expect((await lista.GET(new Request("http://x"), ctxTarefa())).status).toBe(401);
    expect((await lista.POST(envio("a.pdf", PDF), ctxTarefa())).status).toBe(401);
  });

  it("envia, lista sem o endereço do arquivo e guarda quem enviou", async () => {
    h.usuario = ANA;
    const { lista } = await rotas();
    const res = await lista.POST(envio("Planta baixa — térreo.pdf", PDF), ctxTarefa());
    expect(res.status).toBe(201);
    const { anexo } = await res.json();
    expect(anexo).toMatchObject({ tarefaId, nome: "Planta baixa — térreo.pdf", tamanho: PDF.length, enviadoPor: ANA.email, enviadoPorNome: ANA.name });
    expect(anexo).not.toHaveProperty("url");

    const { anexos } = await (await lista.GET(new Request("http://x"), ctxTarefa())).json();
    expect(anexos.map((a: { nome: string }) => a.nome)).toEqual(["Planta baixa — térreo.pdf"]);
    expect(anexos[0]).not.toHaveProperty("url");
    expect(anexos[0]).not.toHaveProperty("blob");
    // O arquivo está no disco, dentro da pasta da tarefa.
    expect(fs.readdirSync(path.join(tmp, "data", "uploads", "tarefas", tarefaId))).toHaveLength(1);
  });

  it("recusa tipo não aceito, conteúdo que não bate com a extensão, vazio e grande demais", async () => {
    h.usuario = ANA;
    const { lista } = await rotas();
    expect((await lista.POST(envio("instalador.exe", Buffer.from("MZ....")), ctxTarefa())).status).toBe(415);
    expect((await lista.POST(envio("pagina.html", Buffer.from("<script>")), ctxTarefa())).status).toBe(415);
    const falso = await lista.POST(envio("laudo.pdf", Buffer.from("não é pdf")), ctxTarefa());
    expect(falso.status).toBe(415);
    expect((await falso.json()).error).toContain("não é um .pdf válido");
    expect((await lista.POST(envio("vazio.pdf", Buffer.alloc(0)), ctxTarefa())).status).toBe(422);
    const grande = Buffer.concat([PDF, Buffer.alloc(4 * 1024 * 1024)]);
    expect((await lista.POST(envio("grande.pdf", grande), ctxTarefa())).status).toBe(413);
  });

  it("tarefa que não existe ou id inválido: 404", async () => {
    h.usuario = ANA;
    const { lista } = await rotas();
    expect((await lista.POST(envio("a.pdf", PDF), ctxTarefa("00000000-0000-4000-8000-000000000000"))).status).toBe(404);
    expect((await lista.GET(new Request("http://x"), ctxTarefa("nao-e-uuid"))).status).toBe(404);
  });

  it("download: PDF e foto abrem no navegador, o resto baixa; ?baixar=1 sempre baixa; sem adivinhar o tipo", async () => {
    h.usuario = BRUNO;
    const { lista, anexo } = await rotas();
    const foto = (await (await lista.POST(envio("Quadro geral.jpg", JPG), ctxTarefa())).json()).anexo;
    const docx = (await (await lista.POST(envio("Memorial.docx", DOCX), ctxTarefa())).json()).anexo;

    const verFoto = await anexo.GET(new Request("http://x"), ctxAnexo(foto.id));
    expect(verFoto.status).toBe(200);
    expect(verFoto.headers.get("Content-Type")).toBe("image/jpeg");
    expect(verFoto.headers.get("Content-Disposition")).toMatch(/^inline;/);
    expect(verFoto.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(Buffer.from(await verFoto.arrayBuffer()).equals(JPG)).toBe(true);

    expect((await anexo.GET(new Request("http://x?baixar=1"), ctxAnexo(foto.id))).headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect((await anexo.GET(new Request("http://x"), ctxAnexo(docx.id))).headers.get("Content-Disposition")).toMatch(/^attachment;/);
    // O anexo de outra tarefa não sai por esta.
    expect((await anexo.GET(new Request("http://x"), ctxAnexo(foto.id, "00000000-0000-4000-8000-000000000000"))).status).toBe(404);
  });

  it("excluir: só quem enviou ou um administrador; o arquivo sai do disco", async () => {
    const { lista, anexo } = await rotas();
    h.usuario = ANA;
    const todos = (await (await lista.GET(new Request("http://x"), ctxTarefa())).json()).anexos as { id: string; nome: string; enviadoPor: string }[];
    const daAna = todos.find((a) => a.enviadoPor === ANA.email)!;
    const doBruno = todos.find((a) => a.enviadoPor === BRUNO.email)!;

    const negado = await anexo.DELETE(new Request("http://x"), ctxAnexo(doBruno.id));
    expect(negado.status).toBe(403);
    expect((await anexo.DELETE(new Request("http://x"), ctxAnexo(daAna.id))).status).toBe(200);

    h.usuario = ADMIN;
    expect((await anexo.DELETE(new Request("http://x"), ctxAnexo(doBruno.id))).status).toBe(200);
    expect((await anexo.DELETE(new Request("http://x"), ctxAnexo(doBruno.id))).status).toBe(404);

    const restantes = (await (await lista.GET(new Request("http://x"), ctxTarefa())).json()).anexos;
    expect(restantes).toHaveLength(1);
    expect(fs.readdirSync(path.join(tmp, "data", "uploads", "tarefas", tarefaId))).toHaveLength(1);
  });

  it("a lista de tarefas traz quantos anexos cada uma tem", async () => {
    h.usuario = ANA;
    const { tarefas } = await rotas();
    const d = await (await tarefas.GET()).json();
    expect(d.anexos).toEqual({ [tarefaId]: 1 });
  });

  it("limite por tarefa", async () => {
    h.usuario = ANA;
    const { lista } = await rotas();
    const { MAX_ANEXOS_POR_TAREFA } = await import("@/lib/tasks/anexos");
    for (let i = 1; i < MAX_ANEXOS_POR_TAREFA; i++) {
      expect((await lista.POST(envio(`foto-${i}.jpg`, JPG), ctxTarefa())).status).toBe(201);
    }
    const passou = await lista.POST(envio("mais-uma.jpg", JPG), ctxTarefa());
    expect(passou.status).toBe(409);
    expect((await passou.json()).error).toContain(`${MAX_ANEXOS_POR_TAREFA} anexos`);
  });

  it("excluir a tarefa leva os anexos e os arquivos junto", async () => {
    h.usuario = ANA;
    const { tarefa, tarefas } = await rotas();
    expect((await tarefa.DELETE(new Request("http://x"), ctxTarefa())).status).toBe(200);
    const { getAnexosTarefaStore } = await import("@/lib/tasks/anexos-store");
    expect(await getAnexosTarefaStore().list(tarefaId)).toEqual([]);
    expect(fs.readdirSync(path.join(tmp, "data", "uploads", "tarefas", tarefaId))).toHaveLength(0);
    expect((await (await tarefas.GET()).json()).anexos).toEqual({});
  });
});
