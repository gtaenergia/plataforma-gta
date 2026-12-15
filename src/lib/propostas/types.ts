import { z } from "zod";

/** Modelo e validação de Propostas salvas (histórico / rascunhos). */

export const STATUS_PROPOSTA = [
  { value: "rascunho", label: "Rascunho" },
  { value: "precificada", label: "Precificada" },
  { value: "gerada", label: "Gerada" },
] as const;

export type StatusProposta = (typeof STATUS_PROPOSTA)[number]["value"];

/**
 * Chave de serviço para a proposta manual que não se encaixa em nenhum dos 12
 * configuradores. Fica no mesmo campo `serviceKey` das geradas para que filtro,
 * contagem e referência automática continuem funcionando sem exceção no código.
 */
export const SERVICO_OUTRO = "outro";
export const SERVICO_OUTRO_LABEL = "Outro";

/**
 * Proposta redigida com IA (lib/proposta-ia). Também fica fora da lista de
 * serviços do registro: o serviço de verdade é o tipo escolhido no formulário
 * (`dados.tipoServico`), que é o que as listas mostram.
 */
export const SERVICO_IA = "proposta-ia";
export const SERVICO_IA_LABEL = "Proposta com IA";

/**
 * Nome do serviço de uma proposta, para listas e descrições: o do registro;
 * na avulsa, o nome digitado; na proposta com IA, o tipo escolhido.
 */
export function rotuloDoServico(serviceKey: string, dados: Record<string, unknown> | undefined, doRegistro?: string): string {
  const texto = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  if (serviceKey === SERVICO_OUTRO) return texto(dados?.servicoOutro) || SERVICO_OUTRO_LABEL;
  if (serviceKey === SERVICO_IA) return texto(dados?.tipoServico) || SERVICO_IA_LABEL;
  return doRegistro ?? serviceKey;
}

export interface Proposta {
  id: string;
  serviceKey: string; // "solar"
  cliente: string;
  referencia: string;
  status: StatusProposta;
  /** Configuração completa (entradas + resultados) para reabrir e continuar. */
  dados: Record<string, unknown>;
  /**
   * FormData TRANSFORMADO (schema-shaped) usado na geração do .docx — o que o
   * zodSchema/mapper do serviço esperam. Difere de `dados` (form cru) nos
   * configuradores; usado para regenerar o .docx (Rev 00 da esteira).
   */
  formGerado?: Record<string, unknown>;
  /**
   * Proposta cadastrada à mão, feita fora da plataforma. Não tem configurador
   * por trás, então não pode ser reaberta nem duplicada — o que existe dela é o
   * registro e, enquanto a esteira não expirar o anexo, o PDF.
   */
  manual: boolean;
  criadoPor: string;
  /** Nome do criador resolvido a partir do e-mail (apenas para exibição). */
  criadoPorNome?: string;
  criadoEm: string;
  atualizadoEm: string;
}

export const createPropostaSchema = z.object({
  serviceKey: z.string().trim().min(1),
  cliente: z.string().trim().min(1, "Informe o cliente").max(200),
  referencia: z.string().trim().max(120).default(""),
  status: z.enum(["rascunho", "precificada", "gerada"]).default("rascunho"),
  dados: z.record(z.unknown()).default({}),
  manual: z.boolean().default(false),
});

export const updatePropostaSchema = createPropostaSchema.partial();

/**
 * Campos do cadastro manual. Vão para `dados` em vez de virarem colunas: são
 * exibição, não regra — nenhum cálculo da plataforma depende deles, e uma
 * coluna a mais é uma migração a mais em produção.
 */
export const dadosManualSchema = z.object({
  /**
   * Nome do serviço quando `serviceKey` é "outro". Vira o prefixo da
   * referência, no lugar do literal "OUTRO" — sem ele o código não diria do
   * que a proposta trata.
   */
  servicoOutro: z.string().trim().max(60).optional(),
  valor: z.number().nonnegative().optional(),
  dataEmissao: z.string().trim().max(10).optional(),
  observacoes: z.string().trim().max(2000).optional(),
});
export type DadosManual = z.infer<typeof dadosManualSchema>;

export function statusPropostaLabel(s: StatusProposta): string {
  return STATUS_PROPOSTA.find((x) => x.value === s)?.label ?? s;
}
