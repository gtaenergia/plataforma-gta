import { describe, expect, it } from "vitest";
import { sqlDeAtualizacao, users, type UserStore } from "@/lib/users/store";

/**
 * Salvar a foto de perfil não pode regravar papel, acesso ao Financeiro e
 * situação da conta com valores lidos antes: feito no mesmo instante em que o
 * administrador desativa a pessoa, devolveria o acesso.
 */
describe("sqlDeAtualizacao", () => {
  const AGORA = "2026-12-22T12:00:00.000Z";

  it("a foto só mexe na foto", () => {
    const { sql, valores } = sqlDeAtualizacao("u1", { avatarUrl: "https://x/y.png" }, AGORA);
    expect(sql).toBe("UPDATE users SET atualizado_em = $2, avatar_url = $3 WHERE id = $1 RETURNING *");
    expect(valores).toEqual(["u1", AGORA, "https://x/y.png"]);
  });

  it("false, vazio e null são valores; ausente não altera", () => {
    const { sql, valores } = sqlDeAtualizacao("u1", { active: false, financeiro: false, cargoId: null, avatarUrl: "", name: undefined }, AGORA);
    expect(sql).not.toMatch(/name|role|comercial/);
    expect(valores).toEqual(["u1", AGORA, false, false, "", null]);
  });

  it("campo que não é do cadastro nunca vira coluna", () => {
    const { sql } = sqlDeAtualizacao("u1", { "password_hash = 'x' --": 1, passwordHash: "x" } as never, AGORA);
    expect(sql).toBe("UPDATE users SET atualizado_em = $2 WHERE id = $1 RETURNING *");
  });
});

describe("users()", () => {
  it("uma falha do banco na partida não fica guardada", async () => {
    const g = globalThis as unknown as { __gtaUserStore?: UserStore; __gtaUserSeed?: Promise<void> };
    const antes = { ...g };
    let fora = true;
    g.__gtaUserSeed = undefined;
    g.__gtaUserStore = {
      count: async () => {
        if (fora) throw new Error("banco fora");
        return 1;
      },
    } as unknown as UserStore;
    try {
      await expect(users()).rejects.toThrow("banco fora");
      fora = false;
      await expect(users()).resolves.toBe(g.__gtaUserStore);
    } finally {
      g.__gtaUserStore = antes.__gtaUserStore;
      g.__gtaUserSeed = antes.__gtaUserSeed;
    }
  });
});
