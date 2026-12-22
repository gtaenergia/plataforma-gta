import { describe, expect, it } from "vitest";
import { destinoSeguro } from "@/lib/login/destino";

/**
 * O `?next=` da tela de login é escrito por quem monta o link. Cada caso aqui
 * é um link que levaria a pessoa para fora — ou rodaria script na sessão dela.
 */
describe("destinoSeguro", () => {
  it("mantém o caminho interno, com busca e âncora", () => {
    expect(destinoSeguro("/tarefas/123")).toBe("/tarefas/123");
    expect(destinoSeguro("/crm/clientes?busca=a%20b#topo")).toBe("/crm/clientes?busca=a%20b#topo");
    expect(destinoSeguro("/")).toBe("/");
  });

  it("sem destino, vai para a página inicial", () => {
    for (const v of [null, undefined, ""]) expect(destinoSeguro(v)).toBe("/");
  });

  it("não deixa script virar navegação", () => {
    for (const v of [
      "javascript:alert(1)//",
      "JavaScript:alert(1)//",
      " javascript:alert(1)//",
      "java\nscript:alert(1)//",
      "\u0001javascript:alert(1)//",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "blob:https://x/1",
    ]) {
      expect(destinoSeguro(v), JSON.stringify(v)).toBe("/");
    }
  });

  it("não sai da plataforma, em nenhuma das grafias que o navegador aceita", () => {
    for (const v of [
      "https://site-falso.test/login",
      "//site-falso.test",
      "///site-falso.test",
      "/\\site-falso.test",
      "\\\\site-falso.test",
      "/\t/site-falso.test",
      "/\n/site-falso.test",
      "/.//site-falso.test",
      "/x/..//site-falso.test",
      "site-falso.test",
      "@site-falso.test",
    ]) {
      const d = destinoSeguro(v);
      // A prova que importa: resolvido pelo navegador, continua em casa.
      expect(new URL(d, "https://plataforma.test").origin, JSON.stringify(v)).toBe("https://plataforma.test");
      expect(d.startsWith("//"), JSON.stringify(v)).toBe(false);
    }
  });

  it("não volta para o login nem abre rota de API", () => {
    expect(destinoSeguro("/login?next=/login")).toBe("/");
    expect(destinoSeguro("/api/conta")).toBe("/");
    expect(destinoSeguro("/x/../api/conta")).toBe("/");
  });
});
