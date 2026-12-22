import { describe, expect, it } from "vitest";
import { textoDePlanilha } from "@/lib/format";

describe("textoDePlanilha", () => {
  it("o que a planilha leria como fórmula vira texto", () => {
    for (const v of ['=HYPERLINK("https://x")', "+1+1", "-2+3", "@SOMA(A1)", "\t=1", "\r=1"]) expect(textoDePlanilha(v)).toBe(`'${v}`);
  });

  it("o resto passa como está", () => {
    for (const v of ["Visita técnica", "22/12/2026", "1,50", "a=b", ""]) expect(textoDePlanilha(v)).toBe(v);
    expect(textoDePlanilha(null)).toBe("");
  });
});
