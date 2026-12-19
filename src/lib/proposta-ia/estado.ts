import { z } from "zod";
import { formatBRL, formatDecimal } from "@/lib/format";
import { montarFormaPagamento, type CondPag } from "@/lib/condicoes-pagamento";
import { prefixoDoTipo } from "./catalogo";
import { ANEXO_MAX_QTD, MAX_CARACTERES_DESCRICAO } from "./config";
import type { Figura } from "./figuras";

/**
 * O que a proposta com IA guarda em `proposta.dados`: o formulário, os anexos,
 * o texto redigido e a conversa de alterações. Tudo no mesmo registro do
 * histórico, para a proposta reabrir de onde parou como qualquer rascunho.
 *
 * Este arquivo é usado pela tela e pelo servidor: nada aqui toca em rede, disco
 * ou na API da Anthropic.
 */

// ------------------------------------------------------------------ formulário

const condSchema = z.object({
  modo: z.enum(["parcelas", "combinar"]),
  parcelas: z.array(z.object({ pct: z.string().max(10), texto: z.string().max(200) })).max(12),
});

export const anexoSchema = z.object({
  fileId: z.string().trim().min(1).max(200),
  nome: z.string().trim().min(1).max(200),
  /** O que vai no bloco do pedido: documento (PDF) ou imagem. */
  tipo: z.enum(["pdf", "imagem"]),
  mediaType: z.string().max(60),
  tamanho: z.number().int().nonnegative(),
  enviadoEm: z.string().max(40),
});
export type AnexoProposta = z.infer<typeof anexoSchema>;

const texto = (max: number) => z.string().trim().max(max);

/** O formulário-base, igual para qualquer proposta da GTA. */
export const formularioSchema = z.object({
  clienteNome: texto(200).min(1, "Informe o cliente"),
  cidadeUf: texto(120).min(1, "Informe a cidade/UF"),
  localAtividade: texto(300).default(""),
  engenheiroResponsavel: texto(120).min(1, "Informe o engenheiro responsável"),
  tipoServico: texto(120).min(1, "Informe o tipo de serviço"),
  valorTotal: z.number().positive("Informe o valor da proposta").max(1e9),
  cond: condSchema,
  prazoExecucao: texto(300).min(1, "Informe o prazo de execução"),
  validadeDias: z.coerce.number().int().min(1).max(365),
  dataEmissao: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data de emissão inválida"),
  referenciaSeq: z.coerce.number().int().min(1).max(9999),
  descricao: texto(MAX_CARACTERES_DESCRICAO).min(20, "Descreva o serviço com um pouco mais de detalhe"),
  anexos: z.array(anexoSchema).max(ANEXO_MAX_QTD).default([]),
});
export type FormularioProposta = z.infer<typeof formularioSchema>;

/**
 * O formulário quando o serviço tem configurador. O preço sai do configurador,
 * então não há valor a informar; o engenheiro e o texto também ficam com ele.
 * A descrição e os anexos só servem ao Solar (a fatura de energia), e são
 * opcionais: sem eles o configurador abre só com os dados do cliente.
 */
export const preparoSchema = formularioSchema.extend({
  engenheiroResponsavel: texto(120).default(""),
  valorTotal: z.number().min(0).max(1e9).default(0),
  prazoExecucao: texto(300).default(""),
  descricao: texto(MAX_CARACTERES_DESCRICAO).default(""),
});
export type FormularioPreparo = z.infer<typeof preparoSchema>;

// ------------------------------------------------------------------ o texto redigido

export interface ItemRascunho {
  descricao: string;
  /** R$; 0 = "Incluso no escopo". */
  valor: number;
  condicao: string;
}

/** As partes da proposta que o modelo escreve. O resto do documento é o molde padrão. */
export interface Rascunho {
  titulo: string;
  objeto: string;
  itens: ItemRascunho[];
  observacoes: string[];
  prazoExecucao: string;
}

export interface MensagemConversa {
  papel: "pessoa" | "plataforma";
  texto: string;
  em: string;
  /** Na resposta da plataforma: o texto da proposta naquele momento — é o que volta ao modelo como histórico. */
  rascunho?: Rascunho;
  /** No pedido da pessoa: arquivos enviados junto com ele (voltam ao modelo a cada pedido seguinte). */
  anexos?: AnexoProposta[];
}

/** Todos os arquivos da proposta: os do formulário e os enviados nos pedidos de alteração. */
export function todosOsAnexos(d: { anexos?: AnexoProposta[]; conversa?: MensagemConversa[] }): AnexoProposta[] {
  return [...(d.anexos ?? []), ...(d.conversa ?? []).flatMap((m) => m.anexos ?? [])];
}

export type EtapaPropostaIa = "revisao" | "alteracoes";

export interface DadosPropostaIa extends FormularioProposta {
  /** Elo com o CRM, quando a proposta nasceu de um pedido de lá. */
  negociacaoId?: string;
  rascunho?: Rascunho;
  conversa: MensagemConversa[];
  etapa?: EtapaPropostaIa;
  /** Fotos e gráficos do documento (ver `figuras.ts`). */
  figuras?: Figura[];
  /** Ano da referência: o da abertura da conversa (contagem única, lib/propostas/numeracao.ts). */
  referenciaAno?: number;
  /** A referência que foi para Aprovações: as revisões saem com ela. */
  referenciaFixa?: string;
}

export const totalDosItens = (itens: ItemRascunho[]) => Math.round(itens.reduce((s, i) => s + (i.valor > 0 ? i.valor : 0), 0) * 100) / 100;

/** Valor em pt-BR sem o "R$" — o formato que os configuradores mandam ao /api/gerar. */
const valorParaForm = (v: number) => formatDecimal(v, 2);

/**
 * O formData que o /api/gerar (e a prévia) recebem: o mesmo formato dos
 * configuradores que usam o molde padrão, mais o engenheiro e o prefixo.
 */
export function montarFormData(d: DadosPropostaIa): Record<string, unknown> {
  if (!d.rascunho) throw new Error("A proposta ainda não foi redigida.");
  const r = d.rascunho;
  const total = totalDosItens(r.itens);
  return {
    clienteNome: d.clienteNome,
    cidadeUf: d.cidadeUf,
    localAtividade: d.localAtividade,
    referenciaSeq: d.referenciaSeq,
    ...(d.referenciaAno ? { referenciaAno: d.referenciaAno } : {}),
    ...(d.referenciaFixa ? { referenciaFixa: d.referenciaFixa } : {}),
    dataEmissao: d.dataEmissao,
    validadeDias: d.validadeDias,
    formaPagamento: montarFormaPagamento(d.cond as CondPag, total),
    engenheiroResponsavel: d.engenheiroResponsavel,
    prefixoReferencia: prefixoDoTipo(d.tipoServico),
    titulo: r.titulo,
    objeto: r.objeto,
    prazoExecucao: r.prazoExecucao,
    itens: r.itens.map((i) => ({ descricao: i.descricao, valor: i.valor > 0 ? valorParaForm(i.valor) : "0", condicao: i.condicao })),
    observacoes: r.observacoes,
    // Só ids e números: os bytes das imagens são lidos do armazenamento na hora de montar o .docx.
    figuras: d.figuras ?? [],
  };
}

/** "R$ 12.500,00" — para as mensagens da tela. */
export const brl = (v: number) => formatBRL(v);

/** Lê `proposta.dados` como estado da proposta com IA (o que faltar vira vazio). */
export function lerDados(dados: Record<string, unknown> | undefined): Partial<DadosPropostaIa> & { conversa: MensagemConversa[] } {
  const d = (dados ?? {}) as Partial<DadosPropostaIa>;
  return { ...d, conversa: Array.isArray(d.conversa) ? d.conversa : [] };
}
