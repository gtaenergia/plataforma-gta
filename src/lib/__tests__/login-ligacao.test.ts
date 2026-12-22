import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { SQL_RESERVAR } from "@/lib/login/store";

/**
 * As proteções que moram em tela ou em SQL, onde os outros testes não chegam:
 * confere que continuam LIGADAS. Tirar qualquer uma delas não quebraria nada à
 * vista.
 */

const SRC = path.join(process.cwd(), "src");
const ler = (p: string) => fs.readFileSync(path.join(SRC, p), "utf8");
const arquivos = (fs.readdirSync(SRC, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"));

describe("proteções ligadas", () => {
  it("o ?next= do login só vira navegação depois do filtro", () => {
    const tela = ler("app/login/page.tsx");
    const usos = tela.match(/params\.get\("next"\)/g) ?? [];
    expect(usos.length).toBeGreaterThan(0);
    expect(tela.match(/destinoSeguro\(params\.get\("next"\)\)/g)).toHaveLength(usos.length);
  });

  it("todo .docx desenhado na tela sai sem HTML embutido e sem link perigoso", () => {
    const telas = arquivos.map((f) => ler(f)).filter((s) => /await renderAsync\(/.test(s));
    expect(telas.length).toBeGreaterThan(0);
    for (const s of telas) {
      const depois = s.slice(s.indexOf("await renderAsync("));
      expect(depois).toMatch(/renderAltChunks: false/);
      expect(depois).toMatch(/tirarLinksInseguros\(/);
    }
  });

  it("o texto das pessoas entra na planilha sem virar fórmula", () => {
    expect(ler("components/tracker/AbaRelatorios.tsx")).toMatch(/const escapar = .*textoDePlanilha\(v\)/);
  });

  it("o freio do banco conta e recusa no mesmo comando", () => {
    expect(SQL_RESERVAR).toMatch(/ON CONFLICT \(chave\) DO UPDATE[\s\S]*WHERE login_attempts\.bloqueado_ate IS NULL OR login_attempts\.bloqueado_ate <= \$2/);
  });
});
