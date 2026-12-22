import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_APARELHOS, enderecoDePushValido } from "@/lib/push/endereco";
import { JsonPushStore, SQL_PODAR, desligarAvisosDe } from "@/lib/push/store";

/**
 * Avisos no celular: para onde o servidor envia, e de quem é cada aparelho ao
 * sair, entrar e trocar a senha.
 */

const h = vi.hoisted(() => ({ email: "" as string | null, falhas: 0 }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => (h.email ? { email: h.email } : null) }));
vi.mock("@/lib/push/enviar", () => ({ pushDisponivel: () => true, motivoPushIndisponivel: () => "" }));

const g = globalThis as unknown as { __gtaPushStore?: JsonPushStore };
const ANA = "ana@teste.test";
const BIA = "bia@teste.test";
const recebe = async (email: string) => (await g.__gtaPushStore!.listPara(email)).map((i) => i.endpoint);

const inscrever = async (endpoint: string) => {
  const { POST } = await import("@/app/api/push/route");
  return POST(new Request("https://plataforma.test/api/push", { method: "POST", body: JSON.stringify({ endpoint, p256dh: "a", auth: "b" }) }));
};

beforeEach(() => {
  h.email = ANA;
  h.falhas = 0;
  g.__gtaPushStore = new JsonPushStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "push-")), "p.json"));
});
afterEach(() => {
  g.__gtaPushStore = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("endereço de push", () => {
  it("aceita os serviços dos navegadores", () => {
    for (const e of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://web.push.apple.com/abc",
      "https://wns2-by3p.notify.windows.com/w/?token=abc",
    ]) {
      expect(enderecoDePushValido(e), e).toBe(true);
    }
  });

  it("recusa qualquer outro destino", () => {
    for (const e of [
      "https://servidor-de-alguem.test/",
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/x",
      "https://fcm.googleapis.com@servidor-de-alguem.test/",
      "https://fcm.googleapis.com.servidor-de-alguem.test/",
      "https://falsonotify.windows.com/",
      "https://127.0.0.1/",
      "https://169.254.169.254/latest/meta-data",
      "javascript:alert(1)",
      "",
    ]) {
      expect(enderecoDePushValido(e), e).toBe(false);
    }
  });
});

describe("POST /api/push", () => {
  it("não grava endereço de fora", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await inscrever("https://servidor-de-alguem.test/")).status).toBe(400);
    expect(await recebe(ANA)).toHaveLength(0);
  });

  it("guarda no máximo os aparelhos registrados por último", async () => {
    vi.useFakeTimers();
    const e = (i: number) => `https://fcm.googleapis.com/fcm/send/${i}`;
    // O 0 é o celular: foi o primeiro, mas se registrou de novo por último.
    for (const i of [...Array.from({ length: MAX_APARELHOS }, (_, n) => n), 0, 100]) {
      vi.advanceTimersByTime(1000);
      expect((await inscrever(e(i))).status).toBe(200);
    }
    const ficaram = await recebe(ANA);
    expect(ficaram).toHaveLength(MAX_APARELHOS);
    expect(ficaram).toContain(e(0));
    expect(ficaram).not.toContain(e(1));
    // Em produção quem faz isso é o SQL: a data precisa ser a do último registro.
    expect(SQL_PODAR).toContain("ORDER BY pausada, criado_em DESC");
  });
});

describe("de quem são os avisos deste aparelho", () => {
  const ESTE = "https://fcm.googleapis.com/fcm/send/este";

  /** O navegador, com a inscrição que ele guarda, falando com a rota de verdade. */
  async function navegador() {
    const inscricao = { endpoint: ESTE, getKey: () => new ArrayBuffer(4) };
    vi.stubGlobal("navigator", { userAgent: "Chrome/1", serviceWorker: { getRegistration: async () => ({ pushManager: { getSubscription: async () => inscricao } }) } });
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("window", { PushManager: {}, Notification: {} });
    const rota = await import("@/app/api/push/route");
    vi.stubGlobal("fetch", async (_url: string, init: { method: "POST" | "PATCH"; body: string }) => {
      if (h.falhas > 0) {
        h.falhas--;
        return new Response("", { status: 500 });
      }
      return rota[init.method](new Request("https://plataforma.test/api/push", { method: init.method, body: init.body }));
    });
    return import("@/lib/push/navegador");
  }

  it("sair suspende; entrar de novo retoma", async () => {
    const n = await navegador();
    await inscrever(ESTE);
    await n.pausarAvisosDesteAparelho();
    expect(await recebe(ANA)).toEqual([]);
    expect(await n.restaurarAvisosDesteAparelho()).toBe(true);
    expect(await recebe(ANA)).toEqual([ESTE]);
  });

  it("quem entra com outra conta não vê os avisos da anterior nem passa a receber os que nunca ligou", async () => {
    const n = await navegador();
    await inscrever(ESTE); // Ana ligou, e a sessão dela venceu sem ela sair
    h.email = BIA;
    expect(await n.restaurarAvisosDesteAparelho()).toBe(false);
    expect(await recebe(BIA)).toEqual([]);
    expect(await recebe(ANA)).toEqual([]);
    // Ana entra de novo, e os dela voltam. O Sair de Bia não mexe neles.
    h.email = ANA;
    expect(await n.restaurarAvisosDesteAparelho()).toBe(true);
    h.email = BIA;
    await n.pausarAvisosDesteAparelho();
    expect(await recebe(ANA)).toEqual([ESTE]);
    // Se Bia ligar por vontade própria, o aparelho passa a ser dela.
    await inscrever(ESTE);
    expect(await recebe(BIA)).toEqual([ESTE]);
    expect(await recebe(ANA)).toEqual([]);
  });

  it("senha trocada: todos param, e só volta o aparelho em que se entra com a nova", async () => {
    const n = await navegador();
    await inscrever("https://fcm.googleapis.com/fcm/send/intruso");
    await inscrever(ESTE);
    await desligarAvisosDe(` ${ANA.toUpperCase()} `);
    expect(await recebe(ANA)).toEqual([]);
    h.email = null; // sessão antiga já não vale
    expect(await n.restaurarAvisosDesteAparelho({ insistir: false })).toBe(false);
    h.email = ANA;
    expect(await n.restaurarAvisosDesteAparelho()).toBe(true);
    expect(await recebe(ANA)).toEqual([ESTE]);
  });

  it("uma falha do servidor logo após o login não custa os avisos; a tela só diz ligado se estiver", async () => {
    const n = await navegador();
    await inscrever(ESTE);
    await n.pausarAvisosDesteAparelho();
    h.falhas = 1;
    expect(await n.restaurarAvisosDesteAparelho({ insistir: false }), "o que a tela mostra").toBe(false);
    h.falhas = 2;
    vi.useFakeTimers();
    const r = n.restaurarAvisosDesteAparelho();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await r).toBe(true);
    expect(await recebe(ANA)).toEqual([ESTE]);
  });
});
