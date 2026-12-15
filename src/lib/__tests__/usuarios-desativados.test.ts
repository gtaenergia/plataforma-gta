import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MARCA_DESATIVADO, resolvedorDeNomes, separarEquipe } from "@/lib/users/nomes";

/**
 * Quem sai da equipe continua com o nome nas tarefas, metas e horas que fez:
 * "Nome (Desativado)", e não o e-mail (pedido do dono, 15/12/2026). Vale para
 * a conta desativada e para a excluída — esta, pelo nome que o cadastro
 * guarda na hora da exclusão.
 */

const h = vi.hoisted(() => ({ usuario: { id: "adm", email: "admin@gta.com", name: "Admin", role: "admin" } as unknown }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.usuario }));

describe("resolvedorDeNomes", () => {
  const nome = resolvedorDeNomes({
    usuarios: [{ email: "ana@gta.com", name: "Ana Souza" }],
    desativados: [
      { email: "Diniz@GTA.com", name: "Diniz" },
      { email: "ana@gta.com", name: "Ana (conta antiga)" },
    ],
  });

  it("ativo pelo nome; quem saiu, pelo nome com (Desativado)", () => {
    expect(nome("ana@gta.com")).toBe("Ana Souza");
    expect(nome("diniz@gta.com")).toBe(`Diniz ${MARCA_DESATIVADO}`);
    expect(MARCA_DESATIVADO).toBe("(Desativado)");
  });

  it("não diferencia maiúsculas nem espaços no e-mail", () => {
    expect(nome("  DINIZ@gta.com ")).toBe("Diniz (Desativado)");
  });

  it("o ativo ganha do desativado de mesmo e-mail (a pessoa recadastrada)", () => {
    expect(nome("ana@gta.com")).toBe("Ana Souza");
  });

  it("e-mail desconhecido ou vazio: cada tela mantém a própria volta", () => {
    expect(nome("ninguem@gta.com")).toBeUndefined();
    expect(nome("")).toBeUndefined();
    expect(resolvedorDeNomes({})("ana@gta.com")).toBeUndefined();
  });
});

describe("separarEquipe", () => {
  it("ativos de um lado; desativados e excluídos do outro — o excluído recadastrado conta só pelo cadastro novo", () => {
    const r = separarEquipe(
      [
        { email: "ana@gta.com", name: "Ana", active: true },
        { email: "bia@gta.com", name: "Bia", active: false },
        { email: "caio@gta.com", name: "Caio de volta", active: true },
      ],
      [
        { email: "diniz@gta.com", name: "Diniz" },
        { email: "CAIO@gta.com", name: "Caio" },
      ],
    );
    expect(r.usuarios.map((u) => u.name)).toEqual(["Ana", "Caio de volta"]);
    expect(r.desativados.map((u) => u.name)).toEqual(["Bia", "Diniz"]);
  });
});

describe("a exclusão guarda o nome, e /api/usuarios o entrega", () => {
  let cwdOriginal: string;
  let tmp: string;

  beforeAll(() => {
    cwdOriginal = process.cwd();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "usuarios-desativados-"));
    process.chdir(tmp);
  });
  afterAll(() => {
    process.chdir(cwdOriginal);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("excluir tira a conta e deixa o e-mail e o nome em listRemovidos", async () => {
    const { users } = await import("@/lib/users/store");
    const store = await users();
    const base = { passwordHash: "x", role: "member" as const, mustChangePassword: false };
    await store.create({ ...base, email: "ana@gta.com", name: "Ana Souza", active: true, comercial: true });
    await store.create({ ...base, email: "bia@gta.com", name: "Bia Lima", active: false, comercial: true });
    const diniz = await store.create({ ...base, email: "diniz@gta.com", name: "Diniz Rocha", active: true });

    expect(await store.remove(diniz.id)).toBe(true);
    expect(await store.getByEmail("diniz@gta.com")).toBeNull();
    expect((await store.listRemovidos()).map((r) => [r.email, r.name])).toEqual([["diniz@gta.com", "Diniz Rocha"]]);
    // Conta que não existe: nada muda.
    expect(await store.remove("nao-existe")).toBe(false);
    expect(await store.listRemovidos()).toHaveLength(1);
  });

  it("GET /api/usuarios: `usuarios` só com ativos (os seletores); `desativados` com os inativos e os excluídos", async () => {
    const { GET } = await import("@/app/api/usuarios/route");
    const todos = await (await GET(new Request("http://x/api/usuarios"))).json();
    expect(todos.usuarios.map((u: { email: string }) => u.email).sort()).toEqual(["admin@gta.com", "ana@gta.com"]);
    expect(todos.desativados).toEqual([
      { email: "bia@gta.com", name: "Bia Lima" },
      { email: "diniz@gta.com", name: "Diniz Rocha" },
    ]);

    const comercial = await (await GET(new Request("http://x/api/usuarios?equipe=comercial"))).json();
    expect(comercial.usuarios).toEqual([{ email: "ana@gta.com", name: "Ana Souza" }]);
    expect(comercial.desativados).toHaveLength(2);

    // O que a tela de tarefas faz com a resposta.
    const nome = resolvedorDeNomes(todos);
    expect(nome("diniz@gta.com")).toBe("Diniz Rocha (Desativado)");
    expect(nome("bia@gta.com")).toBe("Bia Lima (Desativado)");
    expect(nome("ana@gta.com")).toBe("Ana Souza");
  });
});
