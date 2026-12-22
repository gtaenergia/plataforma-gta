import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { contagensDaSenhaDaConta, contagensDoLogin, reservarTentativa } from "@/lib/login/freio";
import {
  FALHAS_LIVRES,
  FALHAS_LIVRES_EMAIL,
  FALHAS_LIVRES_IP,
  PENALIDADE_TETO,
  penalidadeSegundos,
  tabelaDePenalidades,
} from "@/lib/login/limite";
import { JsonLoginLimiteStore, type LoginLimiteStore } from "@/lib/login/store";

/**
 * O freio contra adivinhação de senha. O defeito que estes testes travam:
 * contar depois de conferir deixava passar qualquer número de tentativas,
 * desde que fossem simultâneas (60 de 60, medido em 22/12/2026).
 */

const AGORA = Date.UTC(2026, 11, 22, 12, 0, 0);
const novoStore = () => new JsonLoginLimiteStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "freio-")), "t.json"));
const ALVO = "alvo@teste.test";
const IP = "203.0.113.7";

/** Uma tentativa de login (a reserva vale como senha errada até `acertou`). */
const entrar = (
  store: LoginLimiteStore,
  p: { email?: string; ip?: string; aparelho?: string | null } = {},
  agora = AGORA,
) => reservarTentativa(contagensDoLogin({ email: p.email ?? ALVO, ip: p.ip ?? IP, aparelho: p.aparelho ?? null }), { store, agora });

const liberadas = (r: { liberado: boolean }[]) => r.filter((x) => x.liberado).length;

// Cada tentativa grava em disco (store de desenvolvimento): folga para máquina ocupada.
describe("freio do login", { timeout: 30_000 }, () => {
  it("tentativas simultâneas não passam do limite", async () => {
    const store = novoStore();
    const r = await Promise.all(Array.from({ length: 20 }, () => entrar(store)));
    expect(liberadas(r)).toBe(FALHAS_LIVRES + 1);
    for (const x of r) if (!x.liberado) expect(x.espera).toBeGreaterThan(0);
  });

  it("em sequência, bloqueia depois da quinta e libera quando a espera acaba", async () => {
    const store = novoStore();
    for (let i = 0; i <= FALHAS_LIVRES; i++) expect((await entrar(store)).liberado).toBe(true);
    expect(await entrar(store)).toEqual({ liberado: false, espera: 30 });
    expect((await entrar(store, {}, AGORA + 30_000)).liberado).toBe(true);
    expect(await entrar(store, {}, AGORA + 30_000)).toEqual({ liberado: false, espera: 60 });
  });

  it("insistir durante o bloqueio não aumenta a espera", async () => {
    const store = novoStore();
    for (let i = 0; i <= FALHAS_LIVRES; i++) await entrar(store);
    for (let i = 0; i < 5; i++) await entrar(store, {}, AGORA + 10_000);
    expect(await entrar(store, {}, AGORA + 10_000)).toEqual({ liberado: false, espera: 20 });
  });

  it("acertar zera a contagem da pessoa", async () => {
    const store = novoStore();
    for (let i = 0; i < FALHAS_LIVRES; i++) await entrar(store);
    const certa = await entrar(store);
    if (!certa.liberado) throw new Error("devia liberar");
    await certa.acertou();
    const depois = await entrar(store);
    expect(depois.liberado && depois.falhas).toBe(1);
  });

  it("a senha redefinida pelo administrador destranca a conta, e só ela", async () => {
    const store = novoStore();
    for (let i = 0; i < 8; i++) await entrar(store);
    for (let i = 0; i < 8; i++) await reservarTentativa(contagensDaSenhaDaConta({ email: ALVO, ip: IP }), { store, agora: AGORA });
    for (let i = 0; i < 8; i++) await entrar(store, { email: `x${ALVO}`, ip: "203.0.113.8" });
    await store.limparDaConta(` ${ALVO.toUpperCase()} `);
    expect((await entrar(store)).liberado).toBe(true);
    expect((await reservarTentativa(contagensDaSenhaDaConta({ email: ALVO, ip: IP }), { store, agora: AGORA })).liberado).toBe(true);
    expect((await entrar(store, { email: `x${ALVO}`, ip: "203.0.113.8" })).liberado).toBe(false);
  });

  it("uma pessoa errando a senha não tranca o escritório (mesmo IP)", async () => {
    const store = novoStore();
    for (let i = 0; i < 8; i++) await entrar(store);
    expect((await entrar(store, { email: "colega@teste.test" })).liberado).toBe(true);
  });

  it("testar a mesma senha em várias contas para no limite do IP", async () => {
    const store = novoStore();
    const r = [];
    for (let i = 0; i < 25; i++) r.push(await entrar(store, { email: `p${i}@teste.test` }));
    expect(liberadas(r)).toBe(FALHAS_LIVRES_IP + 1);
  });

  it("entrar com uma conta própria não apaga o rastro do IP", async () => {
    const store = novoStore();
    for (let i = 0; i < FALHAS_LIVRES_IP; i++) await entrar(store, { email: `p${i}@teste.test` });
    const propria = await entrar(store, { email: "eu@teste.test" });
    if (!propria.liberado) throw new Error("devia liberar");
    await propria.acertou();
    expect((await entrar(store, { email: "x@teste.test" })).liberado).toBe(true);
    expect((await entrar(store, { email: "y@teste.test" })).liberado).toBe(false);
  });

  it("com o IP acima do limite, quem entra certo não bloqueia o colega seguinte", async () => {
    // Regressão achada na revisão de 22/12/2026: a tentativa certa abria um
    // bloqueio e não o desfazia; o escritório inteiro entrava em fila.
    for (const erros of [FALHAS_LIVRES_IP + 1, FALHAS_LIVRES_IP + 6]) {
      const store = novoStore();
      let t = AGORA;
      for (let i = 0; i < erros; i++) {
        expect((await entrar(store, { email: `p${i}@teste.test` }, t)).liberado).toBe(true);
        t += PENALIDADE_TETO * 1000;
      }
      for (const nome of ["ana", "bia", "caio"]) {
        t += 1000;
        const r = await entrar(store, { email: `${nome}@teste.test`, aparelho: nome }, t);
        if (!r.liberado) throw new Error(`${nome} esperaria ${r.espera} s depois de ${erros} erros`);
        await r.acertou();
      }
      // Os erros continuam contados: o próximo volta a bloquear.
      expect((await entrar(store, { email: "x@teste.test" }, t + 1000)).liberado).toBe(true);
      expect((await entrar(store, { email: "y@teste.test" }, t + 2000)).liberado).toBe(false);
    }
  });

  it("entrar certo não renova a janela: os erros do IP expiram com o escritório em uso", async () => {
    const store = novoStore();
    for (let i = 0; i < FALHAS_LIVRES_IP; i++) await entrar(store, { email: `p${i}@teste.test` });
    for (const minutos of [25, 50, 75]) {
      const r = await entrar(store, { email: "ana@teste.test", aparelho: "ana" }, AGORA + minutos * 60_000);
      if (!r.liberado) throw new Error("devia liberar");
      await r.acertou();
    }
    const t = AGORA + 80 * 60_000;
    expect((await entrar(store, { email: "x@teste.test" }, t)).liberado).toBe(true);
    expect((await entrar(store, { email: "y@teste.test" }, t)).liberado).toBe(true);
  });

  it("um login certo no mesmo instante não apaga os erros dos outros", async () => {
    const store = novoStore();
    await entrar(store, { email: "p@teste.test" }, AGORA - 70 * 60_000); // linha vencida, ainda não varrida
    const certa = await entrar(store, { email: "eu@teste.test" });
    for (let i = 0; i < FALHAS_LIVRES_IP; i++) await entrar(store, { email: `q${i}@teste.test` });
    if (!certa.liberado) throw new Error("devia liberar");
    await certa.acertou();
    expect((await entrar(store, { email: "x@teste.test" }, AGORA + 60_000)).liberado).toBe(true);
    expect((await entrar(store, { email: "y@teste.test" }, AGORA + 60_000)).liberado).toBe(false);
  });

  it("atacar uma conta de muitos IPs para no limite do e-mail", async () => {
    const store = novoStore();
    const r = [];
    for (let i = 0; i < 15; i++) r.push(await entrar(store, { ip: `198.51.100.${i}` }));
    expect(liberadas(r)).toBe(FALHAS_LIVRES_EMAIL + 1);
  });

  it("ninguém tranca a conta de um colega: o aparelho em que ele já entrou continua entrando", async () => {
    const store = novoStore();
    for (let i = 0; i < 15; i++) await entrar(store, { ip: `198.51.100.${i}` });
    expect((await entrar(store, { ip: "192.0.2.1" })).liberado, "aparelho novo, sob ataque").toBe(false);
    expect((await entrar(store, { ip: "192.0.2.1", aparelho: "abc" })).liberado, "aparelho conhecido").toBe(true);
  });

  it("aparelho conhecido também tem limite", async () => {
    const store = novoStore();
    const r = [];
    for (let i = 0; i < 8; i++) r.push(await entrar(store, { ip: `198.51.100.${i}`, aparelho: "abc" }));
    expect(liberadas(r)).toBe(FALHAS_LIVRES + 1);
  });

  it("banco fora do ar não tranca todo mundo", async () => {
    const quebrado = {
      ler: async () => {
        throw new Error("fora");
      },
    } as unknown as LoginLimiteStore;
    expect((await entrar(quebrado)).liberado).toBe(true);
  });
});

describe("freio da senha digitada de novo", () => {
  it("não se mistura com o do login", async () => {
    const store = novoStore();
    const c = contagensDaSenhaDaConta({ email: ALVO, ip: IP });
    for (let i = 0; i <= FALHAS_LIVRES; i++) await reservarTentativa(c, { store, agora: AGORA });
    expect((await reservarTentativa(c, { store, agora: AGORA })).liberado).toBe(false);
    expect((await entrar(store)).liberado).toBe(true);
  });
});

describe("tabelaDePenalidades", () => {
  it("é a mesma regra de penalidadeSegundos, e termina no teto", () => {
    for (const livres of [FALHAS_LIVRES, FALHAS_LIVRES_IP, FALHAS_LIVRES_EMAIL]) {
      const t = tabelaDePenalidades(livres);
      t.forEach((p, i) => expect(p).toBe(penalidadeSegundos(i + 1, livres)));
      expect(t.at(-1)).toBe(PENALIDADE_TETO);
    }
  });
});
