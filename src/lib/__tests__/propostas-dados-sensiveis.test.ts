import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/lib/users/types";
import type { Proposta } from "@/lib/propostas/types";
import { CHAVES_SENSIVEIS, CUSTOS_QUE_A_TELA_USA } from "@/lib/propostas/dados-sensiveis";

/**
 * A equipe, o imposto e a margem de uma proposta só saem da API para quem tem
 * `financeiro.ver`, e quem não os recebe não os apaga ao salvar. As rotas e os
 * armazenamentos são os de verdade, num diretório temporário; a sessão e o
 * cargo são de mentira.
 */

// Importa as rotas inteiras: com a bateria toda rodando, passa dos limites padrão (5 s no teste, 10 s no preparo).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const h = vi.hoisted(() => ({ me: null as unknown, permissoes: [] as string[] }));
vi.mock("@/lib/session", () => ({ getCurrentUser: async () => h.me }));
vi.mock("@/lib/cargos/store", () => ({ cargos: async () => ({ get: async () => ({ id: "c1", nome: "Cargo", permissoes: h.permissoes }) }) }));

const pessoa = (id: string, role: "admin" | "member") =>
  ({ id, email: `${id}@teste.test`, name: id, role, cargoId: "c1", active: true, mustChangePassword: false }) as unknown as User;

/** Valores que não aparecem em mais nenhum lugar: achá-los na resposta é vazamento. */
const EQUIPE = { tipoId: "tipo-sentinela", tipoLivre: "", linhas: [{ email: "sentinela@teste.test", horas: "41,25" }] };
const SENSIVEIS = { equipeGta: EQUIPE, equipeOrcamento: { ...EQUIPE, tipoId: "tipo-sentinela-2" }, imposto: "7,77", margem: "33,33" };
const ABERTOS = { clienteNome: "Cliente Fictício", valorServico: "12.000,00", linhas: [{ funcaoId: "funcao-1", pessoas: "2", horas: "40" }], custoUnitario: "5.000" };
/** O que a tela de quem não tem a permissão manda no lugar do que não recebeu. */
const EM_BRANCO = { equipeGta: { tipoId: "", tipoLivre: "", linhas: [] }, equipeOrcamento: { tipoId: "", tipoLivre: "", linhas: [] }, imposto: "", margem: "" };

const req = (corpo: unknown, method = "POST") => new Request("https://plataforma.test/", { method, body: JSON.stringify(corpo) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

let raiz: string;
let tmp: string;
let r: {
  lista: typeof import("@/app/api/propostas/route");
  uma: typeof import("@/app/api/propostas/[id]/route");
  duplicar: typeof import("@/app/api/propostas/[id]/duplicar/route");
  daProposta: typeof import("@/app/api/orcamentos/da-proposta/route");
};

beforeAll(async () => {
  raiz = process.cwd();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "propostas-sensiveis-"));
  process.chdir(tmp);
  r = {
    lista: await import("@/app/api/propostas/route"),
    uma: await import("@/app/api/propostas/[id]/route"),
    duplicar: await import("@/app/api/propostas/[id]/duplicar/route"),
    daProposta: await import("@/app/api/orcamentos/da-proposta/route"),
  };
});
afterAll(() => {
  process.chdir(raiz);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const semPermissao = () => ((h.me = pessoa("ana", "member")), (h.permissoes = ["orcamentos.criar"]));
const comPermissao = () => ((h.me = pessoa("bia", "member")), (h.permissoes = ["orcamentos.criar", "financeiro.ver"]));
beforeEach(() => semPermissao());

const store = async () => (await import("@/lib/propostas/store")).getPropostaStore();
const nova = async (extra: Partial<Proposta> = {}) =>
  (await store()).create({
    serviceKey: "mao-de-obra", cliente: "Cliente Fictício", referencia: "", status: "gerada", manual: false,
    dados: { ...ABERTOS, ...SENSIVEIS }, formGerado: { clienteNome: "Cliente Fictício", ...SENSIVEIS }, criadoPor: "bia@teste.test", ...extra,
  });
const propostaDe = async (res: Response) => ((await res.json()) as { proposta: Proposta }).proposta;

function semVazamento(resposta: unknown) {
  const texto = JSON.stringify(resposta);
  for (const chave of CHAVES_SENSIVEIS) expect(texto, `a resposta traz "${chave}"`).not.toContain(`"${chave}"`);
  for (const valor of ["sentinela", "41,25", "7,77", "33,33"]) expect(texto, `a resposta traz "${valor}"`).not.toContain(valor);
}

describe("sem financeiro.ver", () => {
  it("nenhuma rota de propostas devolve a equipe, o imposto ou a margem", async () => {
    const p = await nova();
    const detalhe = await propostaDe(await r.uma.GET(req({}), ctx(p.id)));
    semVazamento(detalhe);
    // O resto continua chegando: é com ele que o configurador reabre e mostra o preço.
    expect(detalhe.dados).toMatchObject(ABERTOS);

    semVazamento(await propostaDe(await r.uma.PATCH(req({ dados: { ...detalhe.dados, ...EM_BRANCO } }, "PATCH"), ctx(p.id))));
    // Também quando o salvamento não mexe em `dados`.
    semVazamento(await propostaDe(await r.uma.PATCH(req({ status: "precificada" }, "PATCH"), ctx(p.id))));
    semVazamento(await propostaDe(await r.duplicar.POST(req({}), ctx(p.id))));
    semVazamento(await (await r.lista.GET()).json());
    semVazamento(await propostaDe(await r.lista.POST(req({ serviceKey: "mao-de-obra", cliente: "Outro Cliente", dados: { ...ABERTOS, ...EM_BRANCO } }))));
  });

  it("a proposta de antes da contagem única também sai redigida", async () => {
    const { referenciaAno: _ano, ...dados } = (await nova()).dados;
    void _ano;
    const p = await nova({ dados, referencia: "GTA-2026-CLIENTE-MO-004" });
    const detalhe = await propostaDe(await r.uma.GET(req({}), ctx(p.id)));
    expect(detalhe.dados.referenciaAno).toBe(2026);
    semVazamento(detalhe);
  });

  it("abrir e salvar mantém o custo guardado e grava o que a pessoa mudou", async () => {
    const p = await nova();
    const { dados } = await propostaDe(await r.uma.GET(req({}), ctx(p.id)));
    const res = await r.uma.PATCH(req({ dados: { ...dados, ...EM_BRANCO, valorServico: "15.000,00" } }, "PATCH"), ctx(p.id));
    expect(res.status).toBe(200);
    const guardada = (await (await store()).get(p.id))!;
    expect(guardada.dados).toMatchObject({ ...SENSIVEIS, valorServico: "15.000,00" });
  });

  it("não escreve nas chaves que não vê, nem quando a proposta ainda não as tem", async () => {
    const p = await nova();
    await r.uma.PATCH(req({ dados: { ...ABERTOS, imposto: "1", margem: "99", equipeGta: { tipoId: "x", linhas: [] } } }, "PATCH"), ctx(p.id));
    expect((await (await store()).get(p.id))!.dados).toMatchObject(SENSIVEIS);

    // O rascunho do CRM nasce só com o cliente: em branco, imposto e margem valeriam zero para quem o abrisse depois.
    const doCrm = await nova({ status: "rascunho", dados: { clienteNome: "Cliente Fictício" }, formGerado: undefined });
    await r.uma.PATCH(req({ dados: { ...ABERTOS, ...EM_BRANCO } }, "PATCH"), ctx(doCrm.id));
    const dados = (await (await store()).get(doCrm.id))!.dados;
    expect(dados).toMatchObject(ABERTOS);
    for (const chave of CHAVES_SENSIVEIS) expect(dados).not.toHaveProperty(chave);
  });

  it("a cópia guarda a equipe e as taxas da original, para quem pode vê-las", async () => {
    const p = await nova();
    const copia = await propostaDe(await r.duplicar.POST(req({}), ctx(p.id)));
    expect((await (await store()).get(copia.id))!.dados).toMatchObject(SENSIVEIS);
    comPermissao();
    expect((await propostaDe(await r.uma.GET(req({}), ctx(copia.id)))).dados).toMatchObject(SENSIVEIS);
  });

  it("a assistente e o envio para Aprovações não levam o custo", async () => {
    const p = await nova({ cliente: "Cliente da Assistente" });
    const { acharFerramenta } = await import("@/lib/assistente/ferramentas");
    const f = acharFerramenta("consultar_propostas")!;
    const quem = { email: "ana@teste.test", nome: "ana", admin: false, podeVerEquipe: false, verFinanceiro: false };
    const consulta = (await f.executar(f.esquema.parse({ busca: "Assistente" }) as never, quem, new Date())) as { total: number };
    expect(consulta.total).toBe(1);
    semVazamento(consulta);

    const res = await r.daProposta.POST(req({ propostaId: p.id }));
    expect(res.status).toBe(201);
    semVazamento(await res.json());
  });
});

describe("com financeiro.ver", () => {
  it.each([
    ["pelo cargo", comPermissao],
    ["administrador", () => ((h.me = pessoa("caio", "admin")), (h.permissoes = []))],
  ])("%s: o detalhe, o salvamento e a cópia trazem tudo, e o que a pessoa muda vale", async (_nome, entrar) => {
    entrar();
    const p = await nova();
    const detalhe = await propostaDe(await r.uma.GET(req({}), ctx(p.id)));
    expect(detalhe).toEqual(p);
    const salva = await propostaDe(await r.uma.PATCH(req({ dados: { ...detalhe.dados, margem: "25" } }, "PATCH"), ctx(p.id)));
    expect(salva.dados).toEqual({ ...p.dados, margem: "25" });
    expect((await propostaDe(await r.duplicar.POST(req({}), ctx(p.id)))).dados).toMatchObject({ ...SENSIVEIS, margem: "25" });
  });
});

describe("a lista", () => {
  it("traz de `dados` só o que dá nome ao serviço, com ou sem a permissão", async () => {
    const avulsa = await nova({ serviceKey: "outro", dados: { ...SENSIVEIS, servicoOutro: "Consultoria", valor: 100 } });
    const ia = await nova({ serviceKey: "proposta-ia", dados: { ...ABERTOS, tipoServico: "Inspeção termográfica" } });
    const comum = await nova();
    for (const entrar of [semPermissao, comPermissao]) {
      entrar();
      const { propostas } = (await (await r.lista.GET()).json()) as { propostas: Proposta[] };
      const achar = (id: string) => propostas.find((x) => x.id === id)!;
      expect(achar(avulsa.id).dados).toEqual({ servicoOutro: "Consultoria" });
      expect(achar(ia.id).dados).toEqual({ tipoServico: "Inspeção termográfica" });
      expect(achar(comum.id).dados).toEqual({});
      expect(achar(comum.id)).toMatchObject({ referencia: comum.referencia, cliente: comum.cliente, status: "gerada", manual: false });
      expect(propostas.every((x) => !("formGerado" in x))).toBe(true);
    }
  });
});

describe("a lista de chaves acompanha os configuradores", () => {
  /** Nomes parecidos que não são custo: a folga do consumo, os fatores elétricos e o imposto que é linha da proposta do cliente. */
  const NAO_SAO_CUSTO = ["margemSeguranca", "fatorDemanda", "fatorPotencia", "impostos"];
  const PARECE_CUSTO = /custo|imposto|margem|lucro|markup|fator|equipe|aliq|comissao/i;

  /** O trecho entre a chave aberta depois de `marca` e a que a fecha. */
  function bloco(fonte: string, marca: RegExp): string {
    const m = marca.exec(fonte);
    if (!m) return "";
    const inicio = m.index + m[0].length;
    let nivel = 1;
    for (let i = inicio; i < fonte.length; i++) {
      if (fonte[i] === "{") nivel++;
      else if (fonte[i] === "}" && --nivel === 0) return fonte.slice(inicio, i);
    }
    throw new Error("bloco sem fim");
  }

  it("toda chave gravada com cara de custo está numa das duas listas", () => {
    const pasta = path.join(raiz, "src/components");
    const arquivos = (fs.readdirSync(pasta, { recursive: true }) as string[]).filter((f) => f.endsWith("Configurator.tsx"));
    expect(arquivos.length).toBeGreaterThanOrEqual(10);
    const achadas = new Set<string>();
    for (const f of arquivos) {
      const fonte = fs.readFileSync(path.join(pasta, f), "utf8").replace(/\/\/.*$/gm, "");
      const gravado = bloco(fonte, /\bdados: \{(?= \.\.\.form|\s+clienteNome)/);
      expect(gravado, `${f}: não achei o que ele grava em dados`).not.toBe("");
      const trechos = [gravado, bloco(fonte, /interface Form \{/), bloco(fonte, /const inicial = \(\): Vals => \(\{/)];
      for (const t of trechos) {
        for (const [, chave] of t.matchAll(/\b(\w+)\b(?=\s*[:,}])/g)) if (PARECE_CUSTO.test(chave)) achadas.add(chave);
      }
    }
    expect([...achadas].sort()).toEqual([...CHAVES_SENSIVEIS, ...CUSTOS_QUE_A_TELA_USA, ...NAO_SAO_CUSTO].sort());
  });

  it("nenhum serviço põe uma chave sensível no documento", async () => {
    const { SERVICES } = await import("@/services/registry");
    for (const s of SERVICES) {
      const campos = Object.keys((s.zodSchema as { shape?: Record<string, unknown> }).shape ?? {});
      for (const chave of CHAVES_SENSIVEIS) expect(campos, `${s.key} aceita "${chave}"`).not.toContain(chave);
    }
  });
});
