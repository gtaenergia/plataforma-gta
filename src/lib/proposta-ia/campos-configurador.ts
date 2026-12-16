import { parseBR } from "@/lib/format";
import { POTENCIAS_CA, acharPotencia } from "@/services/carregador/potencias";
import { TIPOS_TELHADO } from "@/services/solar/opcoes";
import { TIPOS_SERVICO } from "./catalogo";

/**
 * Os campos TÉCNICOS de cada configurador que a conversa da proposta com IA
 * pode preencher no rascunho, além dos dados comuns (`dadosComuns` em
 * preparo.ts: cliente, cidade, local, emissão, validade, nº, prazo, condição).
 *
 * Fica fora das telas de propósito: elas são "use client" e puxariam React
 * para o servidor. Por isso as chaves, os rótulos e as opções estão
 * replicados aqui; o teste lê o código-fonte das telas e cobra que cada chave
 * ainda exista no estado inicial delas.
 *
 * Nenhum campo define dinheiro (preço, valor manual, desconto, markup, Fator
 * K, margem, impostos, custo): o preço só sai do cálculo do configurador ou da
 * pessoa na tela. Pelo mesmo motivo ficam de fora o fator de demanda e o fator
 * de potência da subestação e a margem de segurança do Solar — técnicos, mas
 * com nome que se confunde com preço, e o teste barra qualquer chave assim.
 */

export interface CampoConfigurador {
  /** A chave EXATA do campo no form da tela. */
  chave: string;
  /** Como a tela chama o campo. */
  rotulo: string;
  tipo: "numero" | "texto" | "opcao" | "booleano";
  /** Para "opcao": os valores EXATOS que a tela aceita. */
  opcoes?: { valor: string; rotulo: string }[];
  /** "kVA", "m²", "kWh/mês"... */
  unidade?: string;
  /** Uma frase para o modelo saber o que é. */
  ajuda?: string;
  /**
   * Como a tela GUARDA o valor:
   * - "numero": number (vale também para "opcao" cujo valor é número, como a
   *   tensão primária da subestação);
   * - "texto-numerico": string pt-BR, com vírgula decimal e SEM ponto de
   *   milhar ("1200,5"). Sem o ponto porque os serviços simples leem a
   *   quantidade com `Number()` e um `<input type="number">`, em que "2.900"
   *   seria 2,9; as demais telas leem com `parseBR`, que aceita as duas formas.
   */
  formato?: "numero" | "texto-numerico";
  /** Número inteiro (contagens). */
  inteiro?: boolean;
  /** Menor valor aceito. Sem ele, o número só precisa ser maior que zero. */
  minimo?: number;
  /** Maior valor aceito. Sem ele, vale o teto geral (`TETO_NUMERO`). */
  maximo?: number;
}

/**
 * Teto de sanidade de todo número, acima de qualquer área, potência ou
 * contagem real de uma proposta. Barra o número absurdo (1e300) antes que ele
 * vire um texto de centenas de dígitos no rascunho.
 */
const TETO_NUMERO = 10_000_000;

const ENTRADA_POR = [
  { valor: "carga", rotulo: "Carga instalada (kW)" },
  { valor: "demanda", rotulo: "Demanda (kVA)" },
];

const TIPOS_SUBESTACAO = [
  { valor: "Aérea", rotulo: "Aérea" },
  { valor: "Abrigada", rotulo: "Abrigada" },
  { valor: "Pedestal", rotulo: "Pedestal" },
];

/** A alimentação do carregador, como a tela a mostra. */
const FASES_CARREGADOR = [
  { valor: "mono", rotulo: "Monofásico (220 V)" },
  { valor: "tri", rotulo: "Trifásico (380 V)" },
];

/**
 * O que a tela do carregador mostra quando o rascunho não traz o campo
 * (FORM_INICIAL de CarregadorConfigurator; o teste confere). A potência e a
 * alimentação só casam com o catálogo em par, então uma depende da outra.
 */
const CARREGADOR_PADRAO = { potenciaKw: 7.4, fase: "mono" as "mono" | "tri" };

/** Congela a tabela inteira: uma lista compartilhada não pode ser alterada por quem a lê. */
function congelar<T>(v: T): T {
  if (v && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v)) congelar(x);
  }
  return v;
}

/**
 * "2,2 / 3,7 / 7,4" — o catálogo de potências da tela do carregador. Barra, e
 * não vírgula, porque a vírgula já é o decimal.
 */
function listarPotencias(fase: "mono" | "tri"): string {
  return POTENCIAS_CA.filter((p) => p.fase === fase)
    .map((p) => String(p.kw).replace(".", ","))
    .join(" / ");
}

/**
 * Congelada: quem precisar mexer numa lista pede uma cópia a
 * `camposDoConfigurador`. ENTRADA_POR e TIPOS_SUBESTACAO servem a mais de um
 * configurador, e uma alteração vazaria para o outro e para `validarCampos`.
 */
export const CAMPOS_POR_CONFIGURADOR: Readonly<Record<string, readonly Readonly<CampoConfigurador>[]>> = congelar({
  /*
   * O dimensionamento técnico vem da leitura da fatura (preparo.ts), que lê
   * consumo, município, distribuidora e tarifa. Aqui entra só o que a pessoa
   * costuma dizer de viva voz. O consumo é uma lista de 12 meses, fora do
   * alcance de um campo simples; a média dita na conversa chega pela leitura.
   * A distribuidora (51 opções) e a tarifa também ficam com a leitura.
   */
  solar: [
    {
      chave: "tipoConexao",
      rotulo: "Tipo de conexão",
      tipo: "opcao",
      opcoes: [
        { valor: "mono", rotulo: "Monofásico" },
        { valor: "bi", rotulo: "Bifásico" },
        { valor: "tri", rotulo: "Trifásico" },
      ],
      ajuda: "Tipo de fornecimento da unidade consumidora, como consta na fatura.",
    },
    {
      chave: "tipoTelhado",
      rotulo: "Tipo de telhado",
      tipo: "opcao",
      opcoes: TIPOS_TELHADO.map((t) => ({ valor: t, rotulo: t })),
      ajuda: "Define o kit de fixação da lista de materiais.",
    },
    {
      chave: "tipoInversor",
      rotulo: "Tipo de inversor",
      tipo: "opcao",
      opcoes: [
        { valor: "string", rotulo: "Inversor (string)" },
        { valor: "micro", rotulo: "Microinversor" },
      ],
    },
    {
      chave: "potenciaPainel",
      rotulo: "Potência do painel (Wp)",
      tipo: "numero",
      unidade: "Wp",
      formato: "numero",
      inteiro: true,
      // A mesma faixa que a leitura da fatura aceita para o módulo.
      minimo: 100,
      maximo: 1000,
      ajuda: "Potência de cada módulo fotovoltaico.",
    },
    {
      chave: "nPaineis",
      rotulo: "Nº de painéis",
      tipo: "numero",
      formato: "numero",
      inteiro: true,
      minimo: 1,
      ajuda: "Só quando a pessoa fixar a quantidade; sem ele, a tela usa a quantidade sugerida pelo consumo.",
    },
    {
      chave: "subgrupo",
      rotulo: "Subgrupo",
      tipo: "opcao",
      opcoes: [
        { valor: "B1", rotulo: "B1 (residencial)" },
        { valor: "B2", rotulo: "B2 (rural)" },
        { valor: "B3", rotulo: "B3 (demais)" },
      ],
      ajuda: "Classe da unidade consumidora; B3 reúne comercial, industrial, serviço público e as demais.",
    },
  ],

  // Fora: fator de demanda e fator de potência (nome que se confunde com
  // preço), valor do projeto, impostos e a assessoria de conexão, que fica na
  // seção de preço e soma dois salários mínimos ao total.
  "projeto-subestacao": [
    { chave: "tipoSE", rotulo: "Tipo de subestação", tipo: "opcao", opcoes: TIPOS_SUBESTACAO },
    {
      chave: "tensaoMt",
      rotulo: "Tensão primária (MT)",
      tipo: "opcao",
      formato: "numero",
      unidade: "kV",
      opcoes: [
        { valor: "13.8", rotulo: "13,8 kV" },
        { valor: "34.5", rotulo: "34,5 kV" },
      ],
    },
    {
      chave: "tensaoBt",
      rotulo: "Tensão secundária (BT)",
      tipo: "opcao",
      formato: "numero",
      unidade: "V",
      opcoes: [
        { valor: "380", rotulo: "380/220 V" },
        { valor: "220", rotulo: "220/127 V" },
        { valor: "440", rotulo: "440/254 V" },
      ],
    },
    {
      chave: "modo",
      rotulo: "Entrada por",
      tipo: "opcao",
      opcoes: ENTRADA_POR,
      ajuda: "Se a pessoa deu a carga instalada (kW) ou a demanda (kVA); a tela calcula só com o campo do modo escolhido. Vindo só um dos dois números, o modo segue esse número.",
    },
    {
      chave: "cargaKw",
      rotulo: "Carga instalada (kW)",
      tipo: "numero",
      unidade: "kW",
      formato: "texto-numerico",
      ajuda: "Usada quando o modo é \"carga\".",
    },
    {
      chave: "demandaKva",
      rotulo: "Demanda (kVA)",
      tipo: "numero",
      unidade: "kVA",
      formato: "texto-numerico",
      ajuda: "Usada quando o modo é \"demanda\".",
    },
    { chave: "qtdSubestacoes", rotulo: "Nº de subestações", tipo: "numero", formato: "numero", inteiro: true, minimo: 1 },
  ],

  // Fora: os custos de materiais, mão de obra e projeto, o valor do serviço
  // e o do equipamento — o preço é custo × Fator K.
  "execucao-subestacao": [
    {
      chave: "potenciaKva",
      rotulo: "Potência (kVA)",
      tipo: "numero",
      unidade: "kVA",
      formato: "texto-numerico",
      ajuda: "Potência da subestação; entra no título e na descrição do item da proposta.",
    },
    { chave: "tipo", rotulo: "Tipo", tipo: "opcao", opcoes: TIPOS_SUBESTACAO },
  ],

  /*
   * Os quatro serviços simples guardam todo campo como texto. A Conexão tem
   * um campo só, o salário mínimo vigente, que é a base do preço (2 SM):
   * nada técnico a preencher.
   */
  conexao: [],

  // Fora: a composição de custo e os valores de projeto e de execução.
  "rede-mt": [
    {
      chave: "extensao",
      rotulo: "Extensão / porte",
      tipo: "texto",
      ajuda: "Texto livre (ex.: 1 km / loteamento 80 lotes); entra na descrição dos itens.",
    },
    {
      chave: "tensao",
      rotulo: "Tensão",
      tipo: "texto",
      unidade: "kV",
      ajuda: "Texto com a unidade (ex.: 13,8 kV); entra na descrição dos itens.",
    },
  ],

  // Fora: o custo logístico e os valores de projeto e de execução.
  spda: [
    {
      chave: "nBlocos",
      rotulo: "Nº de blocos / estruturas",
      tipo: "numero",
      formato: "numero",
      inteiro: true,
      minimo: 1,
      ajuda: "Quantidade de edificações ou estruturas; o gerenciamento de risco é feito por bloco.",
    },
    {
      chave: "areaM2",
      rotulo: "Área total de cobertura (m²)",
      tipo: "numero",
      unidade: "m²",
      formato: "texto-numerico",
      ajuda: "Área de cobertura de todos os blocos somados.",
    },
  ],

  // Fora: o valor por unidade.
  "laudo-inspecao": [
    {
      chave: "qtdUnidades",
      rotulo: "Nº de unidades (torres/edificações)",
      tipo: "numero",
      formato: "texto-numerico",
      inteiro: true,
      minimo: 1,
    },
    {
      chave: "escopoLaudo",
      rotulo: "Escopo do laudo",
      tipo: "texto",
      ajuda: "O que a vistoria cobre; o padrão é \"instalações elétricas, SPDA e iluminação de emergência\". Entra na descrição do item.",
    },
  ],

  // Fora: o valor por semana.
  analisador: [
    {
      chave: "semanas",
      rotulo: "Semanas de medição",
      tipo: "numero",
      formato: "texto-numerico",
      inteiro: true,
      minimo: 1,
      ajuda: "Uma semana (7 dias) é a locação básica.",
    },
  ],

  // Fora: o valor do serviço e o do equipamento (preço = custo × Fator K).
  carregador: [
    {
      chave: "potenciaKw",
      rotulo: "Potência de recarga",
      tipo: "numero",
      unidade: "kW",
      formato: "texto-numerico",
      ajuda: `Catálogo da tela: monofásico ${listarPotencias("mono")} kW; trifásico ${listarPotencias("tri")} kW. Sem a alimentação, ela segue o catálogo; outro par entra como potência livre.`,
    },
    {
      chave: "fase",
      rotulo: "Alimentação",
      tipo: "opcao",
      opcoes: FASES_CARREGADOR,
    },
    {
      chave: "distanciaM",
      rotulo: "Distância (m)",
      tipo: "numero",
      unidade: "m",
      formato: "texto-numerico",
      minimo: 1,
      ajuda: "Comprimento do circuito até o ponto de recarga; entra na queda de tensão e na quantidade de cabo e eletroduto.",
    },
    { chave: "qtdPontos", rotulo: "Nº de pontos", tipo: "numero", formato: "numero", inteiro: true, minimo: 1 },
    {
      chave: "protecaoCcIntegrada",
      rotulo: "Proteção diferencial (NBR 17019)",
      tipo: "booleano",
      ajuda: "Sim quando o carregador tem detecção de 6 mA CC integrada (a tela usa DR Tipo A); não, quando não tem (DR Tipo B, obrigatório).",
    },
  ],

  // Fora: o custo unitário e o valor do serviço (preço = custo × Fator K).
  qgbt: [
    {
      chave: "especificacao",
      rotulo: "Especificação (A / V)",
      tipo: "texto",
      ajuda: "Texto livre (ex.: 350 A / 380 V IP55); entra na descrição do item.",
    },
    { chave: "qtdQuadros", rotulo: "Nº de quadros", tipo: "numero", formato: "numero", inteiro: true, minimo: 1 },
  ],

  /*
   * Só o porte, que a tela lê na hora de montar a descrição de cada
   * disciplina. A área (areaM2), o tipo de edificação (tipo) e as disciplinas
   * (on_*) ficam de fora enquanto a tela, ao reabrir um rascunho, der o objeto
   * e o valor de TODAS as disciplinas como editados à mão
   * (ProjetoBtConfigurator, na leitura da proposta): a área e o tipo não
   * recalculariam o valor sugerido, que ficaria no piso ao lado de uma área de
   * 3.000 m², e a disciplina marcada entraria no preço sem entrar no objeto.
   * Voltam quando a tela marcar como editado só o que veio salvo (v_* e objeto
   * presentes no rascunho). Nessa volta, a disciplina guarda "1" ou "": o ""
   * será "não", e não "não informado", senão a segunda passagem por
   * `validarCampos` (a do núcleo, ao abrir o configurador) a descarta e a tela
   * abre com o padrão. Fora também: o valor de cada disciplina (v_*) e o custo
   * de execução.
   */
  "projeto-bt": [
    {
      chave: "porte",
      rotulo: "Porte / referência",
      tipo: "texto",
      ajuda: "Texto livre (ex.: edifício 21 pav. / 800 m² / galpão industrial); entra na descrição de cada disciplina.",
    },
  ],

  /*
   * A tela só lê do rascunho uma lista fixa de campos, e só como texto
   * (MaoDeObraConfigurator, na retomada da proposta). O conteúdo técnico dela
   * é a equipe — linhas com o id de uma função do catálogo guardado no banco,
   * pessoas e horas — e a lista de materiais com preço unitário: listas, fora
   * do alcance de um campo simples. O resto que ela lê é dado comum, dinheiro
   * (imposto, margem, valor) ou texto da proposta.
   */
  "mao-de-obra": [],

  // Fora: o valor por placa e o valor mínimo.
  limpeza: [
    {
      chave: "qtdPlacas",
      rotulo: "Nº de placas",
      tipo: "numero",
      formato: "texto-numerico",
      inteiro: true,
      minimo: 1,
      ajuda: "Quantidade de módulos fotovoltaicos a limpar.",
    },
  ],
});

const tem = (obj: object, chave: string) => Object.prototype.hasOwnProperty.call(obj, chave);

/**
 * Os campos que a conversa pode preencher neste configurador; vazio se ele não
 * existir. Cópia funda: campos e opções novos, livres para quem os recebe.
 */
export function camposDoConfigurador(chave: string): CampoConfigurador[] {
  if (!tem(CAMPOS_POR_CONFIGURADOR, chave)) return [];
  return CAMPOS_POR_CONFIGURADOR[chave].map((c) => ({ ...c, ...(c.opcoes ? { opcoes: c.opcoes.map((o) => ({ ...o })) } : {}) }));
}

/** "Projeto de subestação" — o nome do serviço, para as mensagens. */
function nomeDoConfigurador(chave: string): string {
  return TIPOS_SERVICO.find((t) => t.configurador === chave)?.label ?? chave;
}

function descreverTipo(c: CampoConfigurador): string {
  if (c.tipo === "opcao") {
    const valores = (c.opcoes ?? []).map((o) =>
      o.valor === o.rotulo || normalizar(o.rotulo).startsWith(`${normalizar(o.valor)} `) ? o.rotulo
      : o.rotulo.includes("(") ? `${o.valor}: ${o.rotulo}`
      : `${o.valor} (${o.rotulo})`,
    );
    return `uma opção entre ${valores.join(", ")}`;
  }
  if (c.tipo === "booleano") return "sim ou não";
  if (c.tipo === "texto") return "texto";
  const partes = [c.inteiro ? "número inteiro" : "número"];
  if (c.unidade) partes.push(`em ${c.unidade}`);
  if (c.minimo !== undefined && c.maximo !== undefined) partes.push(`de ${c.minimo} a ${c.maximo}`);
  else if (c.minimo !== undefined) partes.push(`a partir de ${c.minimo}`);
  else if (c.maximo !== undefined) partes.push(`até ${c.maximo}`);
  else partes.push("maior que zero");
  return partes.join(", ");
}

/**
 * Os campos do configurador em texto compacto, uma linha por campo, para o
 * modelo saber o que pode preencher e em que forma.
 */
export function descreverCampos(chave: string): string {
  const campos = camposDoConfigurador(chave);
  if (!campos.length) return "Este configurador não tem campos técnicos a preencher pela conversa.";
  return campos.map((c) => `- ${c.chave} (${c.rotulo}): ${descreverTipo(c)}.${c.ajuda ? ` ${c.ajuda}` : ""}`).join("\n");
}

// ------------------------------------------------------------------ validação

const normalizar = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Teto de um campo de texto: são linhas curtas da tela, não parágrafos. */
const MAX_TEXTO = 300;

const VERDADEIRO = new Set(["sim", "s", "true", "verdadeiro", "1"]);
const FALSO = new Set(["nao", "n", "false", "falso", "0"]);

/** "1200,5": vírgula decimal, sem ponto de milhar. Ver `formato`. */
function textoNumerico(n: number): string {
  return n.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 6 }).replace(".", ",");
}

/**
 * Número dito como number ou como texto pt-BR ("1.200", "112,5", "225 kVA").
 * Tira a unidade do campo do fim, se vier; qualquer outra letra faz o texto
 * não ser número (NaN).
 */
function lerNumero(v: unknown, unidade?: string): number {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return NaN;
  let t = v.trim();
  if (unidade) {
    const t2 = normalizar(t);
    for (const u of [unidade, unidade.replace("²", "2")]) {
      const fim = normalizar(u);
      if (t2.endsWith(fim)) {
        t = t.slice(0, t.length - u.length).trim();
        break;
      }
    }
  }
  t = t.replace(/\s+/g, "");
  if (!/^[-+]?[\d.,]+$/.test(t)) return NaN;
  return parseBR(t);
}

/** O valor recebido, curto, para a frase do problema. */
function mostrar(v: unknown): string {
  let t: string;
  try {
    t = typeof v === "string" ? `"${v}"` : typeof v === "object" ? (JSON.stringify(v) ?? String(v)) : String(v);
  } catch {
    t = "um valor ilegível";
  }
  return t.length > 80 ? `${t.slice(0, 77)}...` : t;
}

/**
 * Como a pessoa diz uma opção: o rótulo inteiro, o rótulo sem o trecho entre
 * parênteses ("Trifásico (380 V)" → "trifasico") e sem a unidade do fim
 * ("380/220 V" → "380/220").
 */
function formasDoRotulo(rotulo: string): string[] {
  const inteiro = normalizar(rotulo);
  const semParenteses = normalizar(rotulo.replace(/\s*\([^)]*\)\s*$/, ""));
  const semUnidade = normalizar(rotulo.replace(/\s+[a-zA-Zµ²³°%]+$/, ""));
  return [...new Set([inteiro, semParenteses, semUnidade].filter(Boolean))];
}

/** O valor convertido para o que a tela guarda, ou a frase do problema. */
function converter(c: CampoConfigurador, v: unknown): { valor: unknown } | { problema: string } {
  const nome = `"${c.rotulo}" (${c.chave})`;

  if (c.tipo === "numero") {
    const n = lerNumero(v, c.unidade);
    if (!Number.isFinite(n)) return { problema: `O campo ${nome} precisa de um número; veio ${mostrar(v)}.` };
    if (c.inteiro && !Number.isInteger(n)) return { problema: `O campo ${nome} precisa de um número inteiro; veio ${mostrar(v)}.` };
    // O limite vale para o número como a tela o guarda (6 casas): 0,0000001 vira 0.
    const guardado = Math.round(n * 1e6) / 1e6;
    if (c.minimo !== undefined ? guardado < c.minimo : guardado <= 0) {
      const limite = c.minimo !== undefined ? `no mínimo ${c.minimo}` : "maior que zero";
      return { problema: `O campo ${nome} precisa ser ${limite}; veio ${mostrar(v)}. Deixe-o de fora quando não tiver sido informado.` };
    }
    const teto = c.maximo ?? TETO_NUMERO;
    if (guardado > teto) return { problema: `O campo ${nome} aceita no máximo ${teto}; veio ${mostrar(v)}.` };
    return { valor: c.formato === "texto-numerico" ? textoNumerico(guardado) : guardado };
  }

  if (c.tipo === "texto") {
    const t =
      typeof v === "string" ? v.replace(/\s+/g, " ").trim()
      : typeof v === "number" && Number.isFinite(v) ? `${textoNumerico(v)}${c.unidade ? ` ${c.unidade}` : ""}`
      : null;
    if (t === null) return { problema: `O campo ${nome} precisa de um texto; veio ${mostrar(v)}.` };
    if (t.length > MAX_TEXTO) return { problema: `O campo ${nome} aceita até ${MAX_TEXTO} caracteres; veio um texto de ${t.length}.` };
    return { valor: t };
  }

  if (c.tipo === "booleano") {
    const b =
      typeof v === "boolean" ? v
      : typeof v === "number" && (v === 0 || v === 1) ? v === 1
      : typeof v === "string" && VERDADEIRO.has(normalizar(v)) ? true
      : typeof v === "string" && FALSO.has(normalizar(v)) ? false
      : null;
    if (b === null) return { problema: `O campo ${nome} aceita só sim ou não; veio ${mostrar(v)}.` };
    return { valor: b };
  }

  // opção: o valor ou o rótulo, sem acento e sem caixa; opção numérica também pelo número.
  const opcoes = c.opcoes ?? [];
  if (typeof v === "string" || (typeof v === "number" && Number.isFinite(v))) {
    const alvo = normalizar(String(v));
    let achada = opcoes.find((o) => normalizar(o.valor) === alvo || formasDoRotulo(o.rotulo).includes(alvo));
    if (!achada && c.formato === "numero") {
      let n = lerNumero(v, c.unidade);
      // "380/220" (a tensão dita sem o "V"): vale o primeiro número.
      if (!Number.isFinite(n) && typeof v === "string") n = lerNumero(v.match(/\d+(?:[.,]\d+)?/)?.[0] ?? "");
      if (Number.isFinite(n)) achada = opcoes.find((o) => Number(o.valor) === n);
    }
    if (achada) return { valor: c.formato === "numero" ? Number(achada.valor) : achada.valor };
  }
  const lista = opcoes.map((o) => o.rotulo).join(", ");
  return { problema: `O valor ${mostrar(v)} não é uma opção do campo ${nome}. Opções: ${lista}.` };
}

/**
 * Projeto de subestação: a tela mostra, e usa no cálculo, só o campo do modo
 * escolhido, e o padrão é "carga". Demanda informada sem o modo ficaria
 * invisível e a subestação não seria dimensionada; por isso o modo segue o
 * número que veio.
 */
function ajustarSubestacao(campos: Record<string, unknown>, problemas: string[]) {
  const carga = tem(campos, "cargaKw");
  const demanda = tem(campos, "demandaKva");
  if (!tem(campos, "modo")) {
    if (demanda && !carga) campos.modo = "demanda";
    else if (carga && !demanda) campos.modo = "carga";
    else if (carga && demanda) {
      problemas.push('Vieram a carga instalada e a demanda, mas a tela calcula com uma só. Diga qual vale no campo modo ("carga" ou "demanda").');
    }
  } else if (campos.modo === "carga" && demanda && !carga) {
    problemas.push('O modo é "carga", mas veio só a demanda: a tela não a usará. Informe a carga instalada ou troque o modo para "demanda".');
  } else if (campos.modo === "demanda" && carga && !demanda) {
    problemas.push('O modo é "demanda", mas veio só a carga instalada: a tela não a usará. Informe a demanda ou troque o modo para "carga".');
  }
}

/**
 * Carregador: potência e alimentação só casam com o catálogo da tela em par
 * (22 kW é trifásico). Sem a alimentação, ela segue a potência quando o
 * catálogo só tem uma; par que não existe no catálogo entra como potência
 * livre, e a conversa é avisada.
 */
function ajustarCarregador(campos: Record<string, unknown>, problemas: string[]) {
  const temPotencia = tem(campos, "potenciaKw");
  const kw = temPotencia ? parseBR(String(campos.potenciaKw)) : CARREGADOR_PADRAO.potenciaKw;
  const fasesDoCatalogo = (["mono", "tri"] as const).filter((f) => acharPotencia(kw, f));
  if (!tem(campos, "fase")) {
    if (temPotencia && fasesDoCatalogo.length === 1) campos.fase = fasesDoCatalogo[0];
    else if (temPotencia && !fasesDoCatalogo.length) {
      problemas.push(
        `A potência de ${String(campos.potenciaKw)} kW não está no catálogo da tela (monofásico ${listarPotencias("mono")} kW; trifásico ${listarPotencias("tri")} kW): entra como potência livre, com a alimentação monofásica. Diga a alimentação se for trifásica.`,
      );
    }
    return;
  }
  const fase = campos.fase as "mono" | "tri";
  if (!fasesDoCatalogo.includes(fase)) {
    const rotulo = FASES_CARREGADOR.find((f) => f.valor === fase)?.rotulo ?? fase;
    problemas.push(
      temPotencia
        ? `${String(campos.potenciaKw)} kW em ${rotulo} não está no catálogo da tela (${fase === "tri" ? "trifásico" : "monofásico"}: ${listarPotencias(fase)} kW): entra como potência livre.`
        : `Com a alimentação ${rotulo}, informe também a potência (catálogo: ${listarPotencias(fase)} kW); sem ela, a tela abre com ${String(CARREGADOR_PADRAO.potenciaKw).replace(".", ",")} kW, que não é dessa alimentação.`,
    );
  }
}

const AJUSTES: Record<string, (campos: Record<string, unknown>, problemas: string[]) => void> = {
  "projeto-subestacao": ajustarSubestacao,
  carregador: ajustarCarregador,
};

/**
 * Confere o que a conversa quer preencher no configurador: descarta chave
 * desconhecida, converte cada valor para o que a tela guarda e devolve os
 * problemas em frases legíveis. Valor nulo, indefinido ou texto vazio é
 * "não informado" e só é deixado de fora. Nunca lança.
 */
export function validarCampos(chave: string, entrada: Record<string, unknown>): { campos: Record<string, unknown>; problemas: string[] } {
  const campos: Record<string, unknown> = {};
  const problemas: string[] = [];
  try {
    if (!tem(CAMPOS_POR_CONFIGURADOR, chave)) {
      return { campos, problemas: [`O configurador "${chave}" não existe.`] };
    }
    if (entrada === null || typeof entrada !== "object" || Array.isArray(entrada)) {
      return { campos, problemas: ["Os campos precisam vir como um objeto com o nome de cada campo e o seu valor."] };
    }
    const lista = CAMPOS_POR_CONFIGURADOR[chave];
    const nome = nomeDoConfigurador(chave);
    for (const [k, v] of Object.entries(entrada)) {
      const campo = lista.find((c) => c.chave === k);
      if (!campo) {
        problemas.push(`O campo "${k}" não existe no configurador "${nome}".`);
        continue;
      }
      if (v === null || v === undefined || (typeof v === "string" && !v.trim())) continue;
      const r = converter(campo, v);
      if ("problema" in r) problemas.push(r.problema);
      else campos[k] = r.valor;
    }
    AJUSTES[chave]?.(campos, problemas);
    return { campos, problemas };
  } catch {
    return { campos: {}, problemas: ["Não foi possível ler os campos enviados."] };
  }
}
