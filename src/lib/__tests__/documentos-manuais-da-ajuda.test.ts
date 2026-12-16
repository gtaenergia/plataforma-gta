import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * O painel Ajuda saiu do menu (15/12/2026): os manuais que tinham sido enviados
 * por ele passam para Documentos, na categoria "Manuais da plataforma", e saem
 * da tabela antiga. Mover, e não copiar: o manual que alguém excluir de
 * Documentos não pode voltar.
 */

let cwdOriginal: string;
let tmp: string;
beforeAll(() => {
  cwdOriginal = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "manuais-da-ajuda-"));
  process.chdir(tmp);
});
afterAll(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const pdf = (texto: string) => Buffer.from(`%PDF-1.4\n${texto}\n%%EOF`);

describe("moverManuaisDaAjuda", () => {
  it("passa cada manual para Documentos com título, descrição, arquivo e autor, e o tira da Ajuda", async () => {
    const { getManuaisStore } = await import("@/lib/ajuda/manuais-store");
    const { getDocumentosStore } = await import("@/lib/documentos/documentos-store");
    const { moverManuaisDaAjuda, CATEGORIA_DOS_MANUAIS } = await import("@/lib/documentos/manuais-da-ajuda");
    const manuais = getManuaisStore();
    const documentos = getDocumentosStore();
    const autor = { enviadoPor: "admin@gta.com", enviadoPorNome: "Administrador" };
    await manuais.create({ titulo: "Manual da plataforma", descricao: "Visão geral", nomeArquivo: "manual.pdf", bytes: pdf("um"), ...autor });
    await manuais.create({ titulo: "Tutorial do Expediente", descricao: "", nomeArquivo: "expediente.pdf", bytes: pdf("dois"), ...autor });
    // Um documento que já estava lá não é tocado.
    await documentos.create({ titulo: "Procuração", descricao: "", categoria: "Modelos", nomeArquivo: "procuracao.pdf", bytes: pdf("p"), ...autor });

    expect(await moverManuaisDaAjuda()).toBe(2);
    expect(await manuais.list()).toEqual([]);
    const lista = await documentos.list();
    expect(lista.map((d) => [d.titulo, d.categoria, d.nomeArquivo, d.enviadoPorNome])).toEqual([
      ["Manual da plataforma", CATEGORIA_DOS_MANUAIS, "manual.pdf", "Administrador"],
      ["Procuração", "Modelos", "procuracao.pdf", "Administrador"],
      ["Tutorial do Expediente", CATEGORIA_DOS_MANUAIS, "expediente.pdf", "Administrador"],
    ]);
    const manual = lista.find((d) => d.titulo === "Manual da plataforma")!;
    expect(manual.descricao).toBe("Visão geral");
    expect((await documentos.conteudo(manual.id))!.toString()).toContain("um");

    // Sem manual na Ajuda, não faz nada — e o manual excluído de Documentos não volta.
    await documentos.remove(manual.id);
    expect(await moverManuaisDaAjuda()).toBe(0);
    expect((await documentos.list()).some((d) => d.titulo === "Manual da plataforma")).toBe(false);
  });

  it("se uma rodada anterior copiou e não apagou, não duplica", async () => {
    const { getManuaisStore } = await import("@/lib/ajuda/manuais-store");
    const { getDocumentosStore } = await import("@/lib/documentos/documentos-store");
    const { moverManuaisDaAjuda, CATEGORIA_DOS_MANUAIS } = await import("@/lib/documentos/manuais-da-ajuda");
    const autor = { enviadoPor: "admin@gta.com", enviadoPorNome: "Administrador" };
    const bytes = pdf("três");
    await getManuaisStore().create({ titulo: "Guia rápido", descricao: "", nomeArquivo: "guia.pdf", bytes, ...autor });
    await getDocumentosStore().create({ titulo: "Guia rápido", descricao: "", categoria: CATEGORIA_DOS_MANUAIS, nomeArquivo: "guia.pdf", bytes, ...autor });

    expect(await moverManuaisDaAjuda()).toBe(1);
    expect(await getManuaisStore().list()).toEqual([]);
    expect((await getDocumentosStore().list()).filter((d) => d.titulo === "Guia rápido")).toHaveLength(1);
  });
});
