import { z } from "zod";
import type { ValoresCampos } from "./campos";
import { parseFatorNumber, parseNumber } from "@/lib/format";

/**
 * Modelo do CRM — as entidades no desenho do RD Station CRM (ver plano da
 * pesquisa), com as convenções desta plataforma: ids gerados na aplicação,
 * datas em ISO string, denormalização por nome em vez de FK (o cadastro que
 * some não quebra a listagem — o nome gravado continua contando a história).
 *
 * A negociação carrega produtos e anotações como jsonb embutido, no mesmo
 * padrão de orcamentos.comentarios/historico: são detalhes dela, não entidades
 * com vida própria.
 */

// ------------------------------------------------------------------ Funil

export interface EtapaFunil {
  id: string;
  nome: string;
}

export interface Funil {
  id: string;
  nome: string;
  /** Ordem do array = ordem no quadro. Máximo de 12 (regra herdada do RD). */
  etapas: EtapaFunil[];
  criadoEm: string;
  atualizadoEm: string;
}

/** Limite herdado do RD Station: funil com mais que isso vira esteira ilegível. */
export const MAX_ETAPAS = 12;

export const etapaSchema = z.object({
  // Sem id = etapa nova; a rota preenche com novaEtapa() antes de gravar.
  id: z.string().trim().optional(),
  nome: z.string().trim().min(1, "Informe o nome da etapa").max(60),
});

export const criarFunilSchema = z.object({
  nome: z.string().trim().min(1, "Informe o nome do funil").max(80),
  etapas: z.array(etapaSchema).min(1, "O funil precisa de ao menos uma etapa").max(MAX_ETAPAS, `Máximo de ${MAX_ETAPAS} etapas`),
});
export const atualizarFunilSchema = criarFunilSchema.partial();

/** Etapas do funil semeado na primeira visita (nomes do padrão RD). */
export const ETAPAS_PADRAO = ["Sem contato", "Contato feito", "Proposta enviada", "Negociação", "Fechamento"] as const;

// ------------------------------------------------------------- Negociação

/** Situação da negociação — as transições moram em machine.ts. */
export type SituacaoNegociacao = "aberta" | "pausada" | "ganha" | "perdida";

export const SITUACAO_LABEL: Record<SituacaoNegociacao, string> = {
  aberta: "Em aberto",
  pausada: "Pausada",
  ganha: "Ganha",
  perdida: "Perdida",
};

export const SITUACAO_TONE: Record<SituacaoNegociacao, "slate" | "green" | "amber" | "red" | "indigo"> = {
  aberta: "indigo",
  pausada: "amber",
  ganha: "green",
  perdida: "red",
};

export type TipoDesconto = "valor" | "percentual";
export type Recorrencia = "unico" | "mensal";

/** Item do catálogo dentro de uma negociação (nome e preço congelados na hora). */
export interface ProdutoNegociado {
  produtoId: string;
  nome: string;
  preco: number;
  quantidade: number;
  desconto: number;
  tipoDesconto: TipoDesconto;
  recorrencia: Recorrencia;
}

/**
 * Registro do histórico da negociação. Imutável de propósito, como no RD:
 * a API só acrescenta — anotação não se edita nem se apaga, para o histórico
 * valer como registro do que de fato aconteceu.
 */
export interface Anotacao {
  id: string;
  /** "nota" = escrita por alguém; "sistema" = gerada por mudança (etapa, situação). */
  tipo: "nota" | "sistema";
  texto: string;
  autor: string;
  autorNome: string;
  criadoEm: string;
}

export interface Negociacao {
  id: string;
  nome: string;
  funilId: string;
  etapaId: string;
  /** Valor negociado quando não há produtos vinculados; com produtos, a soma vence. */
  valor: number;
  empresaId: string;
  empresaNome: string;
  contatoIds: string[];
  responsavel: string; // e-mail
  responsavelNome: string;
  fonteId: string;
  fonteNome: string;
  situacao: SituacaoNegociacao;
  motivoPerdaId: string;
  motivoPerdaNome: string;
  /** Previsão de fechamento (YYYY-MM-DD) ou "". */
  previsao: string;
  /** Avaliação 0–5 (0 = sem avaliação). */
  qualificacao: number;
  produtos: ProdutoNegociado[];
  /** Campos personalizados: id do campo → valor. Ver `lib/crm/campos.ts`. */
  campos: ValoresCampos;
  anotacoes: Anotacao[];
  fechadoEm: string;
  fechadoPor: string;
  criadoPor: string;
  criadoPorNome?: string;
  criadoEm: string;
  atualizadoEm: string;
}

/**
 * Desconto digitado num item. Em R$ é quantia ("1.200" é 1200); em % é número
 * pequeno, e o ponto é decimal ("12.500" é 12,5 %, e não 12.500 %).
 */
export function lerDesconto(texto: string, tipo: TipoDesconto): number {
  return tipo === "percentual" ? parseFatorNumber(texto) : parseNumber(texto);
}

/** Preço de um item já com o desconto aplicado, nunca negativo. */
export function totalDoItem(p: ProdutoNegociado): number {
  const bruto = p.preco * p.quantidade;
  const desconto = p.tipoDesconto === "percentual" ? bruto * (p.desconto / 100) : p.desconto;
  return Math.max(0, bruto - desconto);
}

/**
 * O que a negociação vale, separado por natureza.
 *
 * `recorrencia` era coletada em cada item e ignorada por todas as contas: uma
 * manutenção de R$ 5.000 POR MÊS pesava no funil exatamente como um projeto de
 * R$ 5.000 entregue uma vez. Não era feature faltando — era número errado na
 * tela, e crescia a cada mês somado ao "Vendido".
 *
 * `unico` é o que o funil e os relatórios somam: é dinheiro comparável entre
 * negociações. `mensal` aparece ao lado, com a unidade escrita, porque somar
 * as duas naturezas num número só volta a mentir.
 */
export function valoresDaNegociacao(n: Pick<Negociacao, "valor" | "produtos">): { unico: number; mensal: number } {
  // Sem produtos, o campo livre é o valor — e é sempre pontual: não há onde
  // dizer que aquele número se repete.
  if (!n.produtos.length) return { unico: n.valor, mensal: 0 };
  return n.produtos.reduce(
    (acc, p) => {
      const total = totalDoItem(p);
      if (p.recorrencia === "mensal") acc.mensal += total;
      else acc.unico += total;
      return acc;
    },
    { unico: 0, mensal: 0 },
  );
}

/**
 * O valor comparável da negociação — o que entra no funil e nos relatórios.
 *
 * Deliberadamente NÃO inclui a recorrência: R$ 5.000/mês e R$ 5.000 à vista
 * não são a mesma quantia, e tratá-los como iguais inflava o funil.
 */
export function valorDaNegociacao(n: Pick<Negociacao, "valor" | "produtos">): number {
  return valoresDaNegociacao(n).unico;
}

const texto = (max: number) => z.string().trim().max(max).default("");

export const produtoNegociadoSchema = z.object({
  produtoId: z.string().trim().min(1),
  nome: z.string().trim().min(1).max(255),
  preco: z.number().min(0),
  quantidade: z.number().int().min(1).default(1),
  desconto: z.number().min(0).default(0),
  tipoDesconto: z.enum(["valor", "percentual"]).default("valor"),
  recorrencia: z.enum(["unico", "mensal"]).default("unico"),
});

export const criarNegociacaoSchema = z.object({
  nome: z.string().trim().min(1, "Informe o nome da negociação").max(200),
  funilId: z.string().trim().min(1, "Escolha o funil"),
  etapaId: z.string().trim().min(1, "Escolha a etapa"),
  valor: z.number().min(0).default(0),
  empresaId: texto(64),
  empresaNome: texto(200),
  contatoIds: z.array(z.string()).default([]),
  responsavel: texto(200),
  responsavelNome: texto(200),
  fonteId: texto(64),
  fonteNome: texto(120),
  previsao: texto(10),
  qualificacao: z.number().int().min(0).max(5).default(0),
  produtos: z.array(produtoNegociadoSchema).default([]),
  /**
   * Os valores chegam crus e passam por `sanearValores` na rota, que os
   * confronta com a definição dos campos. Aqui só a forma: um objeto.
   */
  campos: z.record(z.union([z.string(), z.array(z.string())])).default({}),
});

/**
 * Situação, motivo e fechamento ficam FORA do patch: mudam apenas pela rota de
 * transição, que valida a máquina e registra o histórico.
 */
export const atualizarNegociacaoSchema = criarNegociacaoSchema.partial();

// ---------------------------------------------------------------- Contato

export interface Contato {
  id: string;
  nome: string;
  cargo: string;
  email: string;
  telefone: string;
  /** Empresa (cadastro de clientes) — uma por contato, como no RD. */
  empresaId: string;
  empresaNome: string;
  observacoes: string;
  criadoPor: string;
  criadoPorNome?: string;
  criadoEm: string;
  atualizadoEm: string;
}

export const criarContatoSchema = z.object({
  nome: z.string().trim().min(1, "Informe o nome").max(200),
  cargo: texto(120),
  email: texto(200).refine((v) => v === "" || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), "E-mail inválido"),
  telefone: texto(40),
  empresaId: texto(64),
  empresaNome: texto(200),
  observacoes: texto(2000),
});
export const atualizarContatoSchema = criarContatoSchema.partial();

// ----------------------------------------------------------------- Tarefa

/** Os sete tipos do RD — fixos, não customizáveis (lá e aqui). */
export const TIPOS_TAREFA = ["ligacao", "email", "visita", "reuniao", "tarefa", "almoco", "whatsapp"] as const;
export type TipoTarefa = (typeof TIPOS_TAREFA)[number];

export const TIPO_TAREFA_LABEL: Record<TipoTarefa, string> = {
  ligacao: "Ligação",
  email: "E-mail",
  visita: "Visita",
  reuniao: "Reunião",
  tarefa: "Tarefa",
  almoco: "Almoço",
  whatsapp: "WhatsApp",
};

/** De quanto em quanto tempo um compromisso se repete. */
export const UNIDADES_REPETICAO = ["dias", "semanas", "meses"] as const;
export type UnidadeRepeticao = (typeof UNIDADES_REPETICAO)[number];

/**
 * Compromisso comercial: uma ligação, uma visita, um follow-up.
 *
 * Nasceu sempre preso a uma negociação (regra do RD — sem negociação não há
 * tarefa). Deixou de ser: o follow-up de relacionamento — ligar para o cliente
 * a cada três meses, depois da obra entregue — não tem negociação em aberto, e
 * era exatamente o que a GTA não tinha onde marcar. Agora a tarefa é do
 * CLIENTE, e a negociação é opcional. Com negociação, o cliente é o dela.
 *
 * Como no RD, tarefa não se exclui: se o combinado mudou, conclui-se ou
 * adia-se; o agendamento fica contado. A conclusão é o registro do contato —
 * quem fez e o que aconteceu —, e é contando as concluídas que a ficha do
 * cliente diz quantos follow-ups já foram feitos.
 */
export interface TarefaCrm {
  id: string;
  /** "" quando é compromisso só com o cliente. */
  negociacaoId: string;
  negociacaoNome: string;
  /**
   * Cliente do cadastro. Tarefas anteriores ao campo vêm com "" e são
   * atribuídas pelo cliente da negociação — ver `clienteDaTarefa`.
   */
  clienteId: string;
  clienteNome: string;
  tipo: TipoTarefa;
  assunto: string;
  /** Data (YYYY-MM-DD) e hora (HH:mm) do compromisso. */
  data: string;
  hora: string;
  notas: string;
  responsavel: string;
  responsavelNome: string;
  /**
   * Repete a cada `repetirCada` `repetirUnidade`; 0 = não se repete. Ao
   * concluir, a próxima ocorrência nasce como uma tarefa nova — cada contato
   * fica com a sua data, quem fez e o comentário, em vez de um registro só
   * que se reescreve.
   */
  repetirCada: number;
  repetirUnidade: UnidadeRepeticao | "";
  concluida: boolean;
  concluidaEm: string;
  /** Quem FEZ o contato — pode não ser o responsável: alguém cobriu. */
  concluidaPor: string;
  concluidaPorNome: string;
  /** O que aconteceu, escrito na conclusão. */
  comentario: string;
  /**
   * A ocorrência que esta conclusão gerou ("" = nenhuma). Serve para desfazer:
   * reabrir uma conclusão feita por engano apaga a próxima que ela criou.
   */
  proximaId: string;
  criadoPor: string;
  criadoPorNome?: string;
  criadoEm: string;
  atualizadoEm: string;
}

const camposTarefaCrm = {
  tipo: z.enum(TIPOS_TAREFA),
  assunto: z.string().trim().min(1, "Informe o assunto").max(200),
  data: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Informe a data"),
  hora: z
    .string()
    .trim()
    .regex(/^\d{2}:\d{2}$/, "Hora no formato HH:mm")
    .or(z.literal(""))
    .default(""),
  notas: z.string().trim().max(2000).default(""),
  responsavel: z.string().trim().max(200).default(""),
  responsavelNome: z.string().trim().max(200).default(""),
  // Teto de um ano em qualquer unidade: "a cada 400 dias" é digitação errada,
  // não cadência de relacionamento.
  repetirCada: z.number().int().min(0).max(365).default(0),
  repetirUnidade: z.enum(UNIDADES_REPETICAO).or(z.literal("")).default(""),
};

/** Repetição sem unidade não diz quando volta — melhor recusar que adivinhar. */
const repeticaoCompleta = (d: { repetirCada?: number; repetirUnidade?: string }) =>
  !d.repetirCada || !!d.repetirUnidade;
const MSG_REPETICAO = { message: "Informe de quanto em quanto tempo repete.", path: ["repetirUnidade"] };

export const criarTarefaCrmSchema = z
  .object({
    negociacaoId: z.string().trim().max(64).default(""),
    clienteId: z.string().trim().max(64).default(""),
    ...camposTarefaCrm,
  })
  .refine((d) => !!d.negociacaoId || !!d.clienteId, { message: "Escolha o cliente.", path: ["clienteId"] })
  .refine(repeticaoCompleta, MSG_REPETICAO);

/**
 * `concluida` fica fora: concluir/reabrir tem rota própria, que grava o
 * histórico. Cliente e negociação também: trocar o dono de um compromisso
 * depois de feito reescreveria a contagem de follow-ups de dois clientes.
 */
export const atualizarTarefaCrmSchema = z
  .object(camposTarefaCrm)
  .partial()
  // No patch, unidade ausente é "manter a gravada" — só o vazio explícito é
  // falta. O estado final é conferido na rota, já somado ao que está gravado.
  .refine((d) => !d.repetirCada || d.repetirUnidade !== "", MSG_REPETICAO);

// ------------------------------------------- Catálogos (fonte, motivo de perda)

/** Item de catálogo simples: fontes de negociação e motivos de perda. */
export interface ItemCatalogo {
  id: string;
  nome: string;
  descricao: string;
  criadoEm: string;
  atualizadoEm: string;
}

export const criarItemCatalogoSchema = z.object({
  // 2–40 no motivo de perda é regra do RD; vale bem para fontes também.
  nome: z.string().trim().min(2, "Mínimo de 2 caracteres").max(40),
  descricao: texto(200),
});
export const atualizarItemCatalogoSchema = criarItemCatalogoSchema.partial();

export const FONTES_PADRAO = ["Indicação", "Site", "Redes sociais", "Prospecção ativa", "Outro"] as const;
export const MOTIVOS_PERDA_PADRAO = ["Preço", "Sem orçamento", "Escolheu concorrente", "Sem resposta", "Projeto adiado"] as const;

// ---------------------------------------------------------------- Produto

/**
 * Item do catálogo de produtos e serviços. Não se exclui — só se oculta
 * (regra do RD: excluir apagaria o passado dos relatórios).
 */
export interface ProdutoCrm {
  id: string;
  nome: string;
  descricao: string;
  precoBase: number;
  oculto: boolean;
  /**
   * Serviço da plataforma que produz este item ("solar", "spda"…), quando há um.
   *
   * É o elo que faz o pedido de proposta nascer sabendo qual configurador abrir
   * e qual tipo de demanda consumir. Vazio é resposta legítima: nem tudo que se
   * negocia tem configurador, e chutar aqui mandaria o técnico para a tela
   * errada.
   */
  serviceKey: string;
  criadoEm: string;
  atualizadoEm: string;
}

export const criarProdutoCrmSchema = z.object({
  nome: z.string().trim().min(2, "Mínimo de 2 caracteres").max(255),
  descricao: texto(500),
  precoBase: z.number().min(0).default(0),
  serviceKey: texto(60),
});
export const atualizarProdutoCrmSchema = criarProdutoCrmSchema.partial().extend({
  oculto: z.boolean().optional(),
});
