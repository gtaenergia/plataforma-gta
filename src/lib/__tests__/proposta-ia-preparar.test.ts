import { describe, expect, it } from "vitest";
import { TIPOS_SERVICO } from "@/lib/proposta-ia/catalogo";
import { preparoSchema } from "@/lib/proposta-ia/estado";
import {
  COM_CAMPOS_DE_TEXTO,
  COM_CAMPOS_NUMERICOS,
  esquemaSolar,
  montarEntradaSolar,
  municipioDaBase,
  type LeituraSolar,
} from "@/lib/proposta-ia/preparo";
import { ESQUEMA_RESPOSTA } from "@/lib/proposta-ia/prompt";

/**
 * A leitura da fatura vira a entrada do configurador Solar (preparo.ts). A
 * abertura do configurador pela conversa está em proposta-conversa.test.ts.
 */

const FATURA = { fileId: "file_fatura", nome: "fatura-outubro.pdf", tipo: "pdf" as const, mediaType: "application/pdf", tamanho: 210000, enviadoEm: "2026-12-15T10:00:00Z" };

const FORM_SOLAR = {
  clienteNome: "Residência Família Moreira",
  cidadeUf: "Goiânia/GO",
  localAtividade: "",
  engenheiroResponsavel: "",
  tipoServico: "Energia solar fotovoltaica",
  valorTotal: 0,
  cond: { modo: "parcelas", parcelas: [{ pct: "100", texto: "na contratação" }] },
  prazoExecucao: "",
  validadeDias: 20,
  dataEmissao: "2026-12-15",
  referenciaSeq: 1,
  descricao: "Telhado colonial. Prever 20% a mais de consumo por causa de ar-condicionado novo.",
  anexos: [FATURA],
};

/** Onze meses lidos (falta março), a fatura de outra cidade. */
const LEITURA: LeituraSolar = {
  consumoMensal: [
    { mes: 1, kwh: 280 }, { mes: 2, kwh: 270 }, { mes: 4, kwh: 250 }, { mes: 5, kwh: 240 }, { mes: 6, kwh: 230 },
    { mes: 7, kwh: 235 }, { mes: 8, kwh: 245 }, { mes: 9, kwh: 260 }, { mes: 10, kwh: 275 }, { mes: 11, kwh: 285 }, { mes: 12, kwh: 300 },
  ],
  municipio: "Ibema",
  uf: "PR",
  tipoConexao: "mono",
  distribuidora: "Copel-DIS",
  subgrupo: "B1",
  tarifaEnergia: 0.8912,
  margemSeguranca: 20,
  tipoTelhado: "Colonial",
  valorKit: 0,
  potenciaModulo: 0,
  tipoInversor: "",
  observacoes: ["A cidade do formulário (Goiânia/GO) é diferente do endereço da instalação na fatura (Ibema/PR)."],
};

describe("Leitura da fatura → entrada do configurador Solar", () => {
  it("acha o município na base de irradiação sem depender de acento ou caixa", () => {
    expect(municipioDaBase("Goiânia", "GO")).toBe("GOIANIA - GO");
    expect(municipioDaBase("ibema", "pr")).toBe("IBEMA - PR");
    expect(municipioDaBase("Cidade Que Não Existe", "GO")).toBe("");
  });

  it("põe cada mês no lugar do calendário e completa o que falta com a média, avisando", () => {
    const f = preparoSchema.parse(FORM_SOLAR);
    const { dados, resumo } = montarEntradaSolar(f, LEITURA);
    expect(dados.consumo).toHaveLength(12);
    expect(dados.consumo[0]).toBe("280");
    expect(dados.consumo[3]).toBe("250");
    // Março faltou: entra a média dos onze lidos.
    const media = Math.round(LEITURA.consumoMensal.reduce((s, c) => s + c.kwh, 0) / 11);
    expect(dados.consumo[2]).toBe(String(media));
    expect(resumo.estimados).toEqual([2]);
    expect(resumo.observacoes.some((o) => o.includes("março") && o.includes(String(media)))).toBe(true);
    expect(dados.municipio).toBe("IBEMA - PR");
    expect(dados.tarifaEnergia).toBe("0,8912");
    expect(dados).toMatchObject({ margemSeguranca: 20, tipoConexao: "mono", distribuidora: "Copel-DIS", subgrupo: "B1", tipoTelhado: "Colonial" });
    // O que não foi informado fica fora: vale o padrão do configurador.
    expect(dados).not.toHaveProperty("kit");
    expect(dados).not.toHaveProperty("potenciaPainel");
    expect(dados).not.toHaveProperty("tipoInversor");
  });

  it("sem município na fatura usa o do formulário; distribuidora e telhado fora da lista são descartados", () => {
    const f = preparoSchema.parse(FORM_SOLAR);
    const { dados, resumo } = montarEntradaSolar(f, { ...LEITURA, municipio: "", uf: "", distribuidora: "Inventada", tipoTelhado: "Palha", tarifaEnergia: 0 });
    expect(dados.municipio).toBe("GOIANIA - GO");
    expect(dados).not.toHaveProperty("distribuidora");
    expect(dados).not.toHaveProperty("tipoTelhado");
    expect(dados).not.toHaveProperty("tarifaEnergia");
    expect(resumo.tarifaEnergia).toBe(0);
  });

  it("nada lido: consumo em branco e o aviso para preencher", () => {
    const f = preparoSchema.parse(FORM_SOLAR);
    const { dados, resumo } = montarEntradaSolar(f, { ...LEITURA, consumoMensal: [], municipio: "Atlântida", uf: "XX" });
    expect(dados.consumo).toEqual(Array(12).fill(""));
    expect(dados).not.toHaveProperty("municipio");
    expect(resumo.observacoes.some((o) => o.includes("Nenhum consumo"))).toBe(true);
    expect(resumo.observacoes.some((o) => o.includes("Atlântida/XX"))).toBe(true);
  });

  it("todo configurador do catálogo tem o formato dos campos definido", () => {
    const comConfigurador = TIPOS_SERVICO.flatMap((t) => (t.configurador ? [t.configurador] : []));
    expect([...COM_CAMPOS_NUMERICOS, ...COM_CAMPOS_DE_TEXTO].sort()).toEqual([...comConfigurador].sort());
  });

  it("os esquemas de resposta seguem as regras da API: objetos fechados e todos os campos obrigatórios", () => {
    const conferir = (s: Record<string, any>, onde: string) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      if (s.type === "object") {
        expect(s.additionalProperties, onde).toBe(false);
        expect([...s.required].sort(), onde).toEqual(Object.keys(s.properties).sort());
        for (const [k, v] of Object.entries(s.properties)) conferir(v as Record<string, unknown>, `${onde}.${k}`);
      }
      if (s.type === "array") conferir(s.items, `${onde}[]`);
      for (const proibido of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) expect(s[proibido], `${onde}.${proibido}`).toBeUndefined();
    };
    conferir(esquemaSolar(), "solar");
    conferir(ESQUEMA_RESPOSTA as unknown as Record<string, unknown>, "redacao");
  });
});
