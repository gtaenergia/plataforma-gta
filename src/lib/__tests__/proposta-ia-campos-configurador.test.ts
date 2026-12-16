import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TIPOS_SERVICO } from "@/lib/proposta-ia/catalogo";
import {
  CAMPOS_POR_CONFIGURADOR,
  camposDoConfigurador,
  descreverCampos,
  validarCampos,
  type CampoConfigurador,
} from "@/lib/proposta-ia/campos-configurador";
import { TIPOS_TELHADO } from "@/services/solar/opcoes";

/**
 * Os campos técnicos que a conversa da proposta com IA preenche em cada
 * configurador. A lista é uma cópia do que está nas telas ("use client", que
 * não se importam no servidor); estes testes leem o código-fonte delas como
 * TEXTO e cobram que chave, rótulo, opções e tipo guardado continuem lá. Tela
 * mudou e o teste quebrou: atualize campos-configurador.ts junto.
 */

const CHAVES_DO_CATALOGO = TIPOS_SERVICO.flatMap((t) => (t.configurador ? [t.configurador] : []));

/** Os campos de `dadosComuns` (preparo.ts): já vêm preenchidos, não são da conversa técnica. */
const CAMPOS_COMUNS = [
  "clienteNome", "cidadeUf", "localAtividade", "dataEmissao", "validadeDias", "referenciaSeq",
  "prazoExecucao", "cond", "negociacaoId", "formaPagamento",
];

/** Pedaços de nome que sugerem dinheiro. */
const SUGEREM_PRECO = ["preco", "valor", "desconto", "markup", "fator", "margem", "custo", "imposto"];

const sem = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const SIMPLES = "src/components/servicos-simples-configs.ts";

/**
 * Onde cada tela guarda o estado inicial do form. `interface Form` existe nas
 * telas tipadas; nos serviços simples e no Projeto BT o form é um
 * Record<string, string>.
 */
const FONTES: Record<string, { arquivo: string; inicial: string; tipado: boolean }> = {
  solar: { arquivo: "src/components/solar/SolarConfigurator.tsx", inicial: "const FORM_INICIAL", tipado: true },
  "projeto-subestacao": { arquivo: "src/components/subestacao/SubestacaoConfigurator.tsx", inicial: "const FORM_INICIAL", tipado: true },
  "execucao-subestacao": {
    arquivo: "src/components/execucao-subestacao/ExecucaoSubestacaoConfigurator.tsx",
    inicial: "const FORM_INICIAL",
    tipado: true,
  },
  conexao: { arquivo: SIMPLES, inicial: "export const CONEXAO_CONFIG", tipado: false },
  "rede-mt": { arquivo: "src/components/rede-mt/RedeMtConfigurator.tsx", inicial: "const FORM_INICIAL", tipado: true },
  spda: { arquivo: "src/components/spda/SpdaConfigurator.tsx", inicial: "const FORM_INICIAL", tipado: true },
  "laudo-inspecao": { arquivo: SIMPLES, inicial: "export const LAUDO_CONFIG", tipado: false },
  analisador: { arquivo: SIMPLES, inicial: "export const ANALISADOR_CONFIG", tipado: false },
  carregador: { arquivo: "src/components/carregador/CarregadorConfigurator.tsx", inicial: "const FORM_INICIAL", tipado: true },
  qgbt: { arquivo: "src/components/qgbt/QgbtConfigurator.tsx", inicial: "const FORM_INICIAL", tipado: true },
  "projeto-bt": { arquivo: "src/components/projeto-bt/ProjetoBtConfigurator.tsx", inicial: "const inicial = ", tipado: false },
  "mao-de-obra": { arquivo: "src/components/mao-de-obra/MaoDeObraConfigurator.tsx", inicial: "", tipado: false },
  limpeza: { arquivo: SIMPLES, inicial: "export const LIMPEZA_CONFIG", tipado: false },
};

/**
 * A raiz do projeto pelo endereço deste arquivo, e não pelo diretório atual:
 * outros testes trocam o `process.cwd()` para um diretório temporário.
 */
const RAIZ = fileURLToPath(new URL("../../../", import.meta.url));
const lidos = new Map<string, string>();
const ler = (arquivo: string) => {
  if (!lidos.has(arquivo)) lidos.set(arquivo, readFileSync(path.join(RAIZ, arquivo), "utf8"));
  return lidos.get(arquivo)!;
};

/** O bloco `{ ... }` que começa no primeiro "{" depois do marcador (chaves contadas). */
function bloco(src: string, marcador: string): string {
  const inicio = src.indexOf(marcador);
  expect(inicio, `"${marcador}" não foi achado`).toBeGreaterThanOrEqual(0);
  const abre = src.indexOf("{", inicio);
  let nivel = 0;
  for (let i = abre; i < src.length; i++) {
    if (src[i] === "{") nivel++;
    else if (src[i] === "}" && --nivel === 0) return src.slice(abre, i + 1);
  }
  throw new Error(`bloco de "${marcador}" sem fechamento`);
}

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** O que a tela guarda neste campo, pelo `formato`. */
function tipoGuardado(c: CampoConfigurador): "number" | "string" | "boolean" {
  if (c.formato === "numero") return "number";
  if (c.tipo === "booleano") return "boolean";
  return "string";
}

const COM_CAMPOS = Object.entries(CAMPOS_POR_CONFIGURADOR).filter(([, campos]) => campos.length > 0);

describe("cobertura do catálogo", () => {
  it("toda chave de configurador do catálogo tem entrada, e nenhuma sobra", () => {
    expect(CHAVES_DO_CATALOGO.length).toBeGreaterThanOrEqual(13);
    expect(Object.keys(CAMPOS_POR_CONFIGURADOR).sort()).toEqual([...CHAVES_DO_CATALOGO].sort());
  });

  it("toda chave tem onde conferir a tela", () => {
    expect(Object.keys(FONTES).sort()).toEqual([...CHAVES_DO_CATALOGO].sort());
  });

  it("as listas vazias são as justificadas no código (conexão e mão de obra)", () => {
    const vazias = Object.entries(CAMPOS_POR_CONFIGURADOR).filter(([, c]) => !c.length).map(([k]) => k);
    expect(vazias.sort()).toEqual(["conexao", "mao-de-obra"]);
  });
});

describe("nenhum campo define dinheiro nem repete os dados comuns", () => {
  const todos = Object.entries(CAMPOS_POR_CONFIGURADOR).flatMap(([k, campos]) => campos.map((c) => [k, c] as const));

  it.each(todos)("%s: %o não sugere preço", (_, c) => {
    for (const parte of SUGEREM_PRECO) {
      expect(sem(c.chave), `chave "${c.chave}"`).not.toContain(parte);
      expect(sem(c.rotulo), `rótulo "${c.rotulo}"`).not.toContain(parte);
    }
  });

  it.each(todos)("%s: %o não é dado comum", (_, c) => {
    expect(CAMPOS_COMUNS).not.toContain(c.chave);
  });
});

describe("forma dos campos", () => {
  const todos = Object.entries(CAMPOS_POR_CONFIGURADOR).flatMap(([k, campos]) => campos.map((c) => [k, c] as const));

  it("chave única em cada configurador", () => {
    for (const [k, campos] of Object.entries(CAMPOS_POR_CONFIGURADOR)) {
      const chaves = campos.map((c) => c.chave);
      expect(new Set(chaves).size, k).toBe(chaves.length);
    }
  });

  it.each(todos)("%s: %o é coerente com o tipo", (_, c) => {
    expect(c.rotulo.trim()).not.toBe("");
    if (c.tipo === "opcao") {
      expect(c.opcoes?.length).toBeGreaterThan(0);
      // Sem ambiguidade: valor e rótulo são casados sem acento e sem caixa.
      const valores = c.opcoes!.map((o) => sem(o.valor));
      const rotulos = c.opcoes!.map((o) => sem(o.rotulo));
      expect(new Set(valores).size).toBe(valores.length);
      expect(new Set(rotulos).size).toBe(rotulos.length);
      if (c.formato === "numero") for (const o of c.opcoes!) expect(Number.isFinite(Number(o.valor))).toBe(true);
      expect([undefined, "numero"]).toContain(c.formato);
    } else {
      expect(c.opcoes).toBeUndefined();
    }
    if (c.tipo === "numero") expect(["numero", "texto-numerico"]).toContain(c.formato);
    if (c.tipo === "texto") expect(c.formato).toBeUndefined();
    if (c.tipo === "booleano") expect([undefined, "texto-marcado"]).toContain(c.formato);
    if (c.tipo !== "numero") {
      expect(c.inteiro).toBeUndefined();
      expect(c.minimo).toBeUndefined();
      expect(c.maximo).toBeUndefined();
    }
  });
});

describe("a lista confere com o código-fonte das telas", () => {
  it.each(COM_CAMPOS)("%s: cada chave está no estado inicial da tela", (chave, campos) => {
    const fonte = FONTES[chave];
    const src = ler(fonte.arquivo);
    const inicial = bloco(src, fonte.inicial);
    for (const c of campos) {
      if (fonte.arquivo === SIMPLES) {
        expect(inicial, c.chave).toContain(`name: "${c.chave}"`);
      } else if (chave === "projeto-bt" && c.chave.startsWith("on_")) {
        // As disciplinas entram no estado inicial por `on_${d.id}`.
        expect(inicial).toContain("`on_${d.id}`");
        expect(src, c.chave).toContain(`id: "${c.chave.slice(3)}"`);
      } else {
        expect(inicial, c.chave).toMatch(new RegExp(`(^|[\\s{,])${escapar(c.chave)}\\s*:`, "m"));
      }
    }
  });

  it.each(COM_CAMPOS)("%s: rótulos e opções existem na tela", (chave, campos) => {
    const src = ler(FONTES[chave].arquivo);
    for (const c of campos) {
      expect(src, `rótulo de ${c.chave}`).toContain(c.rotulo);
      for (const o of c.opcoes ?? []) {
        if (chave === "solar" && c.chave === "tipoTelhado") continue; // vem de TIPOS_TELHADO, conferido abaixo
        expect(src, `rótulo da opção ${o.valor} de ${c.chave}`).toContain(o.rotulo);
        expect(src.includes(`"${o.valor}"`) || src.includes(`{${o.valor}}`), `valor da opção ${o.valor} de ${c.chave}`).toBe(true);
      }
    }
  });

  it("o telhado do Solar usa a mesma lista da tela", () => {
    expect(ler(FONTES.solar.arquivo)).toContain("TIPOS_TELHADO.map((t) => <option");
    const telhado = CAMPOS_POR_CONFIGURADOR.solar.find((c) => c.chave === "tipoTelhado")!;
    expect(telhado.opcoes!.map((o) => o.valor)).toEqual([...TIPOS_TELHADO]);
  });

  const tipados = COM_CAMPOS.filter(([k]) => FONTES[k].tipado);

  it("ao menos três telas tipadas são conferidas", () => {
    expect(tipados.length).toBeGreaterThanOrEqual(3);
  });

  it.each(tipados)("%s: o formato guardado bate com a interface Form da tela", (chave, campos) => {
    const form = bloco(ler(FONTES[chave].arquivo), "interface Form");
    for (const c of campos) {
      const m = new RegExp(`(^|\\s)${escapar(c.chave)}\\??:\\s*([^;]+);`, "m").exec(form);
      expect(m, `${c.chave} não está em interface Form`).not.toBeNull();
      const tipo = m![2].trim();
      const esperado = tipoGuardado(c);
      if (esperado !== "string") {
        expect(tipo, c.chave).toBe(esperado);
      } else if (tipo !== "string") {
        // União de literais: tem de ser exatamente as opções.
        const literais = [...tipo.matchAll(/"([^"]*)"/g)].map((x) => x[1]);
        expect(literais.length, `${c.chave}: ${tipo}`).toBeGreaterThan(0);
        expect(c.tipo).toBe("opcao");
        expect(literais.sort()).toEqual(c.opcoes!.map((o) => o.valor).sort());
      }
    }
  });

  it.each(COM_CAMPOS.filter(([k]) => !FONTES[k].tipado))("%s: tela de texto só recebe texto", (_, campos) => {
    for (const c of campos) expect(tipoGuardado(c), c.chave).toBe("string");
  });

  it("Mão de obra: a tela só lê do rascunho uma lista fixa de campos, e como texto", () => {
    const src = ler(FONTES["mao-de-obra"].arquivo);
    const lidosComoTexto = [...src.matchAll(/typeof dados\.(\w+) === "string"/g)].map((m) => m[1]);
    expect(lidosComoTexto).toContain("objeto"); // o padrão de leitura ainda é este
    for (const c of CAMPOS_POR_CONFIGURADOR["mao-de-obra"]) {
      expect(c.tipo, c.chave).toBe("texto");
      expect(lidosComoTexto, c.chave).toContain(c.chave);
    }
  });
});

describe("validarCampos", () => {
  it.each(COM_CAMPOS)("%s: valor válido de cada campo sai no tipo que a tela guarda", (chave, campos) => {
    const entrada = Object.fromEntries(
      campos.map((c) => [
        c.chave,
        c.tipo === "numero" ? String(c.minimo ?? 1) : c.tipo === "opcao" ? c.opcoes![0].rotulo : c.tipo === "booleano" ? "sim" : "exemplo",
      ]),
    );
    // Potência e alimentação do carregador só valem em par do catálogo.
    if (chave === "carregador") entrada.potenciaKw = "7,4";
    const r = validarCampos(chave, entrada);
    expect(r.problemas).toEqual([]);
    for (const c of campos) expect(typeof r.campos[c.chave], c.chave).toBe(tipoGuardado(c));
  });

  it("número: number na tela tipada, texto pt-BR sem ponto de milhar na de texto", () => {
    expect(validarCampos("spda", { nBlocos: "3", areaM2: 3790.5 })).toEqual({ campos: { nBlocos: 3, areaM2: "3790,5" }, problemas: [] });
    expect(validarCampos("spda", { areaM2: "3.790 m²" }).campos).toEqual({ areaM2: "3790" });
    expect(validarCampos("spda", { areaM2: "1.234,5" }).campos).toEqual({ areaM2: "1234,5" });
    expect(validarCampos("spda", { areaM2: "800 m2" }).campos).toEqual({ areaM2: "800" });
    expect(validarCampos("carregador", { potenciaKw: 7.4, distanciaM: "35 m" }).campos).toEqual({ potenciaKw: "7,4", distanciaM: "35", fase: "mono" });
    expect(validarCampos("execucao-subestacao", { potenciaKva: "1.500 kVA" }).campos).toEqual({ potenciaKva: "1500" });
  });

  it("serviço simples: a quantidade sai sem ponto de milhar, que a tela lê com Number()", () => {
    const { campos } = validarCampos("limpeza", { qtdPlacas: 2900 });
    expect(campos).toEqual({ qtdPlacas: "2900" });
    expect(Math.floor(Number(campos.qtdPlacas))).toBe(2900);
  });

  it("opção: aceita o valor ou o rótulo, sem acento e sem caixa", () => {
    expect(validarCampos("projeto-subestacao", { tipoSE: "abrigada" }).campos).toEqual({ tipoSE: "Abrigada" });
    expect(validarCampos("projeto-subestacao", { tipoSE: "AEREA" }).campos).toEqual({ tipoSE: "Aérea" });
    expect(validarCampos("carregador", { fase: "trifasico (380 v)" }).campos).toEqual({ fase: "tri" });
    expect(validarCampos("carregador", { fase: "mono" }).campos).toEqual({ fase: "mono" });
    // Como a pessoa fala: o rótulo sem o trecho entre parênteses.
    expect(validarCampos("carregador", { fase: "trifásico", potenciaKw: 22 }).campos).toEqual({ fase: "tri", potenciaKw: "22" });
    expect(validarCampos("solar", { subgrupo: "b3" }).campos).toEqual({ subgrupo: "B3" });
    expect(validarCampos("solar", { tipoTelhado: "telha metalica", subgrupo: "b3 (demais)" }).campos).toEqual({
      tipoTelhado: "Telha metálica",
      subgrupo: "B3",
    });
  });

  it("opção numérica: sai como número, dita pelo rótulo ou pelo número", () => {
    expect(validarCampos("projeto-subestacao", { tensaoMt: "13,8 kV", tensaoBt: "220/127 V" }).campos).toEqual({ tensaoMt: 13.8, tensaoBt: 220 });
    expect(validarCampos("projeto-subestacao", { tensaoMt: 34.5, tensaoBt: "380" }).campos).toEqual({ tensaoMt: 34.5, tensaoBt: 380 });
    expect(validarCampos("projeto-subestacao", { tensaoMt: "34,5", tensaoBt: "440 V" }).campos).toEqual({ tensaoMt: 34.5, tensaoBt: 440 });
  });

  it("opção inválida é recusada, com as opções na frase", () => {
    const r = validarCampos("projeto-subestacao", { tipoSE: "Subterrânea", tensaoMt: 69 });
    expect(r.campos).toEqual({});
    expect(r.problemas).toHaveLength(2);
    expect(r.problemas[0]).toContain("Subterrânea");
    expect(r.problemas[0]).toContain("Aérea, Abrigada, Pedestal");
    expect(r.problemas[1]).toContain("13,8 kV, 34,5 kV");
  });

  it("booleano: sim/não/true/false viram boolean", () => {
    for (const [v, b] of [["sim", true], ["Não", false], ["nao", false], ["true", true], ["false", false], [true, true], [false, false], [1, true], [0, false]] as const) {
      expect(validarCampos("carregador", { protecaoCcIntegrada: v }).campos, String(v)).toEqual({ protecaoCcIntegrada: b });
    }
    const r = validarCampos("carregador", { protecaoCcIntegrada: "talvez" });
    expect(r.campos).toEqual({});
    expect(r.problemas[0]).toContain("sim ou não");
  });

  it("Projeto BT: só o porte; área, tipo e disciplinas ficam de fora enquanto a tela não os recalcula", () => {
    const r = validarCampos("projeto-bt", { porte: "galpão industrial", on_forca: false, areaM2: 3000 });
    expect(r.campos).toEqual({ porte: "galpão industrial" });
    expect(r.problemas).toHaveLength(2);
  });

  it.each(COM_CAMPOS)("%s: a saída validada passa de novo igual (o núcleo valida duas vezes)", (chave, campos) => {
    const entrada = Object.fromEntries(
      campos.map((c) => [c.chave, c.tipo === "numero" ? String(c.minimo ?? 2) : c.tipo === "opcao" ? c.opcoes![c.opcoes!.length - 1].rotulo : c.tipo === "booleano" ? "não" : "exemplo"]),
    );
    const uma = validarCampos(chave, entrada);
    const duas = validarCampos(chave, uma.campos);
    expect(duas.campos).toEqual(uma.campos);
    expect(duas.problemas).toEqual(uma.problemas);
  });

  it("carregador: a alimentação segue a potência do catálogo; par fora do catálogo é avisado", () => {
    expect(validarCampos("carregador", { potenciaKw: "22 kW" })).toEqual({ campos: { potenciaKw: "22", fase: "tri" }, problemas: [] });
    expect(validarCampos("carregador", { potenciaKw: 7.4 })).toEqual({ campos: { potenciaKw: "7,4", fase: "mono" }, problemas: [] });
    expect(validarCampos("carregador", { potenciaKw: 22, fase: "mono" }).problemas[0]).toContain("potência livre");
    expect(validarCampos("carregador", { fase: "tri" }).problemas[0]).toContain("informe também a potência");
    expect(validarCampos("carregador", { potenciaKw: 15 }).problemas[0]).toContain("não está no catálogo");
  });

  it("número: o limite vale depois do arredondamento, e há um teto geral", () => {
    expect(validarCampos("spda", { areaM2: 0.0000001 }).problemas[0]).toContain("maior que zero");
    expect(validarCampos("spda", { nBlocos: 1e300 }).problemas[0]).toContain("no máximo");
    expect(validarCampos("spda", { areaM2: "1e300" }).campos).toEqual({});
  });

  it("chave desconhecida é descartada e listada", () => {
    const r = validarCampos("spda", { valorProjeto: 5000, nBlocos: 2, custoLogistico: "300" });
    expect(r.campos).toEqual({ nBlocos: 2 });
    expect(r.problemas).toEqual([
      'O campo "valorProjeto" não existe no configurador "SPDA e gerenciamento de risco".',
      'O campo "custoLogistico" não existe no configurador "SPDA e gerenciamento de risco".',
    ]);
  });

  it.each([
    ["negativo", { areaM2: -5 }],
    ["zero", { areaM2: 0 }],
    ["NaN", { areaM2: Number.NaN }],
    ["infinito", { areaM2: Number.POSITIVE_INFINITY }],
    ["texto que não é número", { areaM2: "uns 3 mil" }],
    ["unidade errada", { areaM2: "3 km" }],
    ["inteiro quebrado", { nBlocos: 2.5 }],
    ["contagem zero", { nBlocos: 0 }],
    ["booleano no lugar de número", { nBlocos: true }],
  ])("número %s é recusado", (_, entrada) => {
    const r = validarCampos("spda", entrada as Record<string, unknown>);
    expect(r.campos).toEqual({});
    expect(r.problemas).toHaveLength(1);
    expect(r.problemas[0]).toMatch(/^O campo "/);
  });

  it("respeita a faixa do campo", () => {
    expect(validarCampos("solar", { potenciaPainel: "550" }).campos).toEqual({ potenciaPainel: 550 });
    expect(validarCampos("solar", { potenciaPainel: 50 }).problemas[0]).toContain("no mínimo 100");
    expect(validarCampos("solar", { potenciaPainel: 1500 }).problemas[0]).toContain("no máximo 1000");
    expect(validarCampos("carregador", { distanciaM: 0.5 }).problemas[0]).toContain("no mínimo 1");
  });

  it("texto: espaços normalizados, número vira texto, objeto e texto longo recusados", () => {
    expect(validarCampos("rede-mt", { extensao: "  1 km\n  loteamento 80 lotes ", tensao: 13.8 }).campos).toEqual({
      extensao: "1 km loteamento 80 lotes",
      tensao: "13,8 kV",
    });
    expect(validarCampos("rede-mt", { extensao: { km: 1 } }).problemas[0]).toContain("precisa de um texto");
    expect(validarCampos("qgbt", { especificacao: "x".repeat(301) }).problemas[0]).toContain("até 300 caracteres");
  });

  it("nulo, indefinido e texto vazio são \"não informado\": ficam de fora sem problema", () => {
    expect(validarCampos("spda", { nBlocos: null, areaM2: undefined })).toEqual({ campos: {}, problemas: [] });
    expect(validarCampos("qgbt", { especificacao: "   " })).toEqual({ campos: {}, problemas: [] });
  });

  it("Projeto de subestação: o modo acompanha o número que veio", () => {
    expect(validarCampos("projeto-subestacao", { demandaKva: "225 kVA" })).toEqual({ campos: { demandaKva: "225", modo: "demanda" }, problemas: [] });
    expect(validarCampos("projeto-subestacao", { cargaKw: 250 })).toEqual({ campos: { cargaKw: "250", modo: "carga" }, problemas: [] });
    expect(validarCampos("projeto-subestacao", { modo: "Demanda (kVA)", demandaKva: 300 }).campos).toEqual({ modo: "demanda", demandaKva: "300" });

    const ambos = validarCampos("projeto-subestacao", { cargaKw: 250, demandaKva: 225 });
    expect(ambos.campos).not.toHaveProperty("modo");
    expect(ambos.problemas[0]).toContain("modo");

    const contrario = validarCampos("projeto-subestacao", { modo: "carga", demandaKva: 225 });
    expect(contrario.campos).toEqual({ modo: "carga", demandaKva: "225" });
    expect(contrario.problemas[0]).toContain("não a usará");
  });

  it("configurador sem campos recusa tudo (Mão de obra)", () => {
    const r = validarCampos("mao-de-obra", { linhas: [{ funcaoId: "x", pessoas: "2", horas: "40" }], objeto: "Montagem" });
    expect(r.campos).toEqual({});
    expect(r.problemas).toHaveLength(2);
  });

  it("nunca lança: configurador inexistente, entrada que não é objeto, objeto hostil", () => {
    expect(validarCampos("inexistente", { a: 1 })).toEqual({ campos: {}, problemas: ['O configurador "inexistente" não existe.'] });
    expect(validarCampos("constructor", {}).problemas[0]).toContain("não existe");
    for (const ruim of [null, undefined, "texto", 42, [1, 2]]) {
      const r = validarCampos("spda", ruim as unknown as Record<string, unknown>);
      expect(r.campos).toEqual({});
      expect(r.problemas).toHaveLength(1);
    }
    const hostil = new Proxy({}, { ownKeys: () => { throw new Error("boom"); } });
    expect(() => validarCampos("spda", hostil)).not.toThrow();
    expect(validarCampos("spda", hostil).problemas).toHaveLength(1);
    const circular: Record<string, unknown> = {};
    circular.eu = circular;
    expect(() => validarCampos("rede-mt", { extensao: circular })).not.toThrow();
  });
});

describe("camposDoConfigurador e descreverCampos", () => {
  it("chave desconhecida, inclusive herdada de Object, não tem campos", () => {
    expect(camposDoConfigurador("inexistente")).toEqual([]);
    expect(camposDoConfigurador("constructor")).toEqual([]);
    expect(camposDoConfigurador("toString")).toEqual([]);
  });

  it("devolve uma cópia: mexer nela não muda a lista", () => {
    const lista = camposDoConfigurador("spda");
    lista.pop();
    expect(camposDoConfigurador("spda")).toHaveLength(CAMPOS_POR_CONFIGURADOR.spda.length);
  });

  it.each(COM_CAMPOS)("%s: uma linha por campo, com chave e rótulo", (chave, campos) => {
    const linhas = descreverCampos(chave).split("\n");
    expect(linhas).toHaveLength(campos.length);
    campos.forEach((c, i) => expect(linhas[i].startsWith(`- ${c.chave} (${c.rotulo}): `)).toBe(true));
  });

  it("diz as opções, a unidade e os limites", () => {
    const sub = descreverCampos("projeto-subestacao");
    expect(sub).toContain("13.8 (13,8 kV)");
    expect(sub).toContain("Aérea, Abrigada, Pedestal");
    expect(sub).toContain("- demandaKva (Demanda (kVA)): número, em kVA, maior que zero.");
    expect(sub).toContain("- qtdSubestacoes (Nº de subestações): número inteiro, a partir de 1.");
    expect(descreverCampos("solar")).toContain("número inteiro, em Wp, de 100 a 1000");
    expect(descreverCampos("carregador")).toContain("sim ou não");
    const ev = descreverCampos("carregador");
    expect(ev).toContain("7,4");
    expect(ev).toContain("22");
  });

  it("configurador sem campos, ou inexistente, ganha uma frase só", () => {
    for (const chave of ["mao-de-obra", "conexao", "inexistente"]) {
      const texto = descreverCampos(chave);
      expect(texto).not.toContain("\n");
      expect(texto).not.toMatch(/^- /);
      expect(texto.length).toBeGreaterThan(10);
    }
  });
});
