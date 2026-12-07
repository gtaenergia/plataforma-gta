import { z } from "zod";

/**
 * Modelo do Expediente: as metas que cada pessoa assume para o dia, o que foi
 * realizado delas e o encerramento do dia.
 *
 * Nasceu da planilha "Controle de demanda" que a equipe enviava todo fim de
 * expediente no grupo do WhatsApp (Data · Horário · Metas · Realizado ·
 * Observações · Plano de ação). Duas diferenças deliberadas em relação a ela:
 *
 * - **Meta é item, não parágrafo.** Com as metas do dia num texto único, o
 *   "Realizado" saía "Completo" todos os dias — inclusive no dia em que o
 *   orçamento foi feito com consumo estimado e ficou pendente de refazer. Uma
 *   linha por meta, cada uma com seu status, é o que permite apontar o que de
 *   fato ficou para trás.
 * - **O horário não é digitado.** Ele sai dos lançamentos do Apontamentos
 *   (`src/lib/tracker`).
 *
 * Desde 12/2026 o Expediente é livre: encerra-se o dia a qualquer momento, sem
 * lista de pendências, sem comparação com jornada e sem motivo de uma lista
 * pronta (o motivo, quando há, é texto livre na observação). E a meta pode durar
 * mais de um dia (`diaFim`), com o resultado marcado no último.
 */

export type Ymd = string;

export const STATUS_META = [
  { value: "pendente", label: "Pendente" },
  { value: "completo", label: "Completo" },
  { value: "parcial", label: "Parcial" },
  { value: "nao_realizado", label: "Não realizado" },
  // Só a rota de alteração grava "cancelada", sempre com o motivo: é o que
  // substitui a exclusão da meta do planejamento enviado, que sumia sem rastro.
  { value: "cancelada", label: "Cancelada" },
] as const;

export type StatusMeta = (typeof STATUS_META)[number]["value"];

/**
 * Os desfechos que a própria pessoa escolhe no "Realizado". Lista fechada, e não
 * "tudo menos pendente": derivada de `STATUS_META`, ela passaria a oferecer
 * sozinha qualquer status novo — a "Cancelada" apareceria ali sem motivo.
 */
export const STATUS_REALIZADO = ["completo", "parcial", "nao_realizado"] as const;

export type StatusRealizado = (typeof STATUS_REALIZADO)[number];

export function ehStatusRealizado(s: StatusMeta): s is StatusRealizado {
  return (STATUS_REALIZADO as readonly StatusMeta[]).includes(s);
}

/**
 * Onde cada motivo pode ser escolhido: ao mudar a meta de dia, ao cancelá-la ou
 * ao classificá-la como Parcial ou Não realizado no encerramento.
 */
export type UsoMotivo = "mudar_dia" | "cancelar" | "nao_concluida";

/**
 * Por que o planejado mudou — escolhido com um toque, para virar número.
 *
 * `externo` = força maior: a meta não concluída por um desses motivos sai da
 * conta do cumprimento do planejado (ver `FORCA_MAIOR_SAI_DA_CONTA`). "Tempo
 * insuficiente" e "Outro motivo" continuam contando: são o que a própria pessoa
 * controla, e descontá-los faria o indicador medir só a boa vontade.
 * "Lançada por engano" existe só no cancelamento e tira a meta de todos os
 * números — é a meta duplicada, que nunca foi planejada de verdade.
 */
export const MOTIVOS_ALTERACAO = [
  { value: "clima", label: "Condição climática", externo: true, usos: ["mudar_dia", "nao_concluida"] },
  { value: "cliente", label: "Solicitação do cliente", externo: true, usos: ["mudar_dia", "cancelar", "nao_concluida"] },
  { value: "terceiros", label: "Dependência de terceiros", externo: true, usos: ["mudar_dia", "cancelar", "nao_concluida"] },
  { value: "urgencia", label: "Demanda urgente", externo: true, usos: ["mudar_dia", "nao_concluida"] },
  { value: "prioridade", label: "Prioridade redefinida pela gestão", externo: true, usos: ["mudar_dia", "cancelar"] },
  { value: "tempo", label: "Tempo insuficiente", externo: false, usos: ["mudar_dia", "nao_concluida"] },
  { value: "engano", label: "Lançada por engano", externo: false, usos: ["cancelar"] },
  { value: "outro", label: "Outro motivo", externo: false, usos: ["mudar_dia", "cancelar", "nao_concluida"] },
] as const satisfies readonly { value: string; label: string; externo: boolean; usos: readonly UsoMotivo[] }[];

export type MotivoAlteracao = (typeof MOTIVOS_ALTERACAO)[number]["value"];

/** O motivo que tira a meta de todos os indicadores. */
export const MOTIVO_ENGANO: MotivoAlteracao = "engano";

/** Os motivos oferecidos em cada situação, na ordem da lista. */
export function motivosPara(uso: UsoMotivo): (typeof MOTIVOS_ALTERACAO)[number][] {
  return MOTIVOS_ALTERACAO.filter((m) => (m.usos as readonly UsoMotivo[]).includes(uso));
}

export function aceitaMotivo(valor: string, uso: UsoMotivo): valor is MotivoAlteracao {
  return motivosPara(uso).some((m) => m.value === valor);
}

export function motivoAlteracaoLabel(m: MotivoAlteracao | ""): string {
  return MOTIVOS_ALTERACAO.find((x) => x.value === m)?.label ?? "";
}

/** Força maior — ver `MOTIVOS_ALTERACAO`. "" e motivo desconhecido não são. */
export function motivoExterno(m: MotivoAlteracao | ""): boolean {
  return MOTIVOS_ALTERACAO.find((x) => x.value === m)?.externo ?? false;
}

/** "Outro motivo" sem detalhe não diz nada a quem acompanha. */
export function motivoExigeDetalhe(m: MotivoAlteracao | ""): boolean {
  return m === "outro";
}

/**
 * O que acontece com a meta que não foi concluída. São os dois casos que a
 * planilha já mostrava: "refaço no dia tal" e "depende do cliente responder".
 */
export const ENCAMINHAMENTOS = [
  { value: "reprogramar", label: "Reprogramar" },
  { value: "aguardando", label: "Aguardando terceiro" },
] as const;

export type Encaminhamento = (typeof ENCAMINHAMENTOS)[number]["value"] | "";

export interface Meta {
  id: string;
  /** Dono da meta — vem da sessão, nunca do cliente. */
  usuarioEmail: string;
  /** Dia a que a meta pertence (yyyy-mm-dd, calendário local) — o primeiro, na meta de vários dias. */
  dia: Ymd;
  /**
   * Último dia da meta que dura mais de um dia. "" (ou igual a `dia`) = meta de
   * um dia só. A meta aparece em cada dia do período, recebe horas em qualquer
   * um deles, e o resultado é marcado no último.
   */
  diaFim: Ymd | "";
  /** Posição na lista do dia. */
  ordem: number;
  descricao: string;
  /** Tarefa vinculada (src/lib/tasks). "" = meta avulsa: capacitação, atividade interna. */
  tarefaId: string;
  status: StatusMeta;
  /** Motivo de a meta não ter sido concluída (ou ressalva sobre a conclusão). */
  observacao: string;
  /**
   * A categoria do DESFECHO atual: por que foi cancelada, ou por que ficou
   * Parcial ou Não realizado (opcional nesse caso). O detalhe fica em
   * `observacao`. O motivo de uma MUDANÇA DE DIA não fica aqui, e sim no
   * registro de alterações: a classificação posterior o sobrescreveria.
   */
  motivo: MotivoAlteracao | "";
  /** Como a pendência será tratada. */
  planoAcao: string;
  encaminhamento: Encaminhamento;
  /** Novo dia, quando `encaminhamento = "reprogramar"`. "" nos demais casos. */
  reprogramadaPara: Ymd | "";
  /** Meta de onde esta veio por reprogramação. "" = meta original. */
  origemId: string;
  /** Dia da meta de origem, para a tela dizer "Reprogramada de 16/10" sem outra consulta. */
  reprogramadaDe: Ymd | "";
  /** Quantas vezes esta meta já foi adiada, contando a cadeia inteira. 0 = original. */
  reprogramacoes: number;
  criadoEm: string;
  atualizadoEm: string;
}

/**
 * O encerramento de um dia. Sem registro, o dia está aberto.
 *
 * Reabrir NÃO apaga o registro: zera `encerradoEm` e preserva a contagem, para
 * o segundo encerramento sair como "Expediente atualizado". Sem isso, quem
 * acompanha a equipe recebia dois avisos de "encerrado" para o mesmo dia e não
 * tinha como saber qual valia.
 */
export interface DiaExpediente {
  usuarioEmail: string;
  dia: Ymd;
  /** ISO do último encerramento. "" = reaberto e ainda não encerrado de novo. */
  encerradoEm: string;
  /** Quantas vezes o dia foi encerrado. */
  encerramentos: number;
  /** A antiga coluna "Observações" de cumprimento de horário. */
  justificativaHorario: string;
  /** Fotografia do momento do encerramento — o relatório enviado não muda depois. */
  minutosApontados: number;
  minutosJornada: number;
  atualizadoEm: string;
}

/**
 * O planejamento de uma semana, enviado a quem acompanha a equipe.
 *
 * O plano em si são as metas lançadas nos dias da semana — este registro só
 * marca QUE ele foi enviado, e quando. A equipe monta a semana no primeiro dia
 * útil; sem o envio, quem acompanha não tinha como distinguir "ainda não
 * planejou" de "planejou e eu não abri o painel".
 */
export interface PlanoSemana {
  usuarioEmail: string;
  /** Segunda-feira da semana (yyyy-mm-dd). */
  semana: Ymd;
  /** ISO do último envio. */
  enviadoEm: string;
  /** Quantas vezes foi enviado — a partir do segundo, sai como "atualizado". */
  envios: number;
  /** Fotografia do envio: quantas metas a semana tinha. */
  metas: number;
  /**
   * A referência do planejamento — "o planejado" contra o qual o realizado é
   * comparado. [] = sem referência: semana enviada antes desta versão, ou nunca
   * enviada. Forma-se no envio e é refeita enquanto a semana está em montagem
   * (ver `fimDaMontagem`); depois disso, fica fixa.
   */
  itens: ItemPlano[];
  /** ISO de quando a referência se formou. "" = sem referência. */
  referenciaEm: string;
  atualizadoEm: string;
}

/**
 * A fotografia de uma meta no momento em que a referência se forma. A meta não
 * ganha campo de "dia planejado": o item guarda o dia e a descrição planejados,
 * e a meta continua dizendo onde ela está agora.
 */
export interface ItemPlano {
  metaId: string;
  dia: Ymd;
  descricao: string;
  tarefaId: string;
}

export type TipoAlteracao = "mudanca_dia" | "cancelamento" | "reativacao";

/**
 * Uma linha do registro de alterações no planejamento. Só de inclusão: nenhuma
 * rota edita nem apaga, porque é o histórico que quem acompanha a equipe lê.
 *
 * Toda chamada da rota de alteração grava uma linha, com ou sem referência —
 * é o registro que deixa o encerramento reconhecer a cópia reprogramada que a
 * própria pessoa remanejou, e não movê-la de volta.
 */
export interface AlteracaoPlano {
  id: string;
  usuarioEmail: string;
  metaId: string;
  tipo: TipoAlteracao;
  /** Dia da meta no momento da alteração. */
  diaDe: Ymd;
  /** Novo dia, na mudança de dia. "" nos demais tipos. */
  diaPara: Ymd | "";
  /** Fotografia da descrição — a meta pode ser excluída ou reescrita depois. */
  descricao: string;
  motivo: MotivoAlteracao | "";
  detalhe: string;
  /** A meta estava no planejamento já fixo (na referência ou por registro anterior). */
  noPlano: boolean;
  criadoEm: string;
}

/** Verifica se yyyy-mm-dd é uma data real do calendário (rejeita 2026-02-31). */
export function ehYmdReal(s: unknown): s is Ymd {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const ymdSchema = z.string().refine(ehYmdReal, "Data inválida");

/** Um motivo aceito naquela situação (ver `MOTIVOS_ALTERACAO`). */
function motivoSchema(uso: UsoMotivo) {
  return z.custom<MotivoAlteracao>((v) => typeof v === "string" && aceitaMotivo(v, uso), "Motivo inválido");
}

export const createMetaSchema = z.object({
  dia: ymdSchema,
  /** "" = só no dia. Quando informado, não pode ser antes de `dia` (a rota confere). */
  diaFim: ymdSchema.or(z.literal("")).default(""),
  descricao: z.string().trim().min(1, "Descreva a meta").max(500),
  tarefaId: z.string().trim().max(100).default(""),
});

/**
 * Edição parcial. Nenhum campo é exigido junto com outro: a pessoa preenche aos
 * poucos, e nada é cobrado no encerramento (decisão de 12/2026). O
 * encaminhamento (reprogramar ou aguardar terceiro) saiu da tela e não é mais
 * aceito; os campos ficam na meta só para os registros antigos.
 */
export const updateMetaSchema = z
  .object({
    descricao: z.string().trim().min(1, "Descreva a meta").max(500),
    /** O último dia do período; "" volta a meta para um dia só. */
    diaFim: ymdSchema.or(z.literal("")),
    tarefaId: z.string().trim().max(100),
    status: z.enum(["pendente", "completo", "parcial", "nao_realizado"]),
    observacao: z.string().trim().max(2000),
    planoAcao: z.string().trim().max(2000),
    // Só os motivos da meta não concluída: o de cancelamento entra pela rota
    // de alteração, que também grava o registro.
    motivo: motivoSchema("nao_concluida").or(z.literal("")),
  })
  .partial();

const detalheSchema = z.string().trim().max(500).default("");

/**
 * Mudar a meta de dia, cancelá-la ou reativá-la. O motivo chega opcional e é
 * cobrado na rota: só ela sabe se a meta está no planejamento fixo, e uma
 * mensagem dizendo o porquê vale mais que "Dados inválidos".
 */
export const alteracaoMetaSchema = z.discriminatedUnion("acao", [
  z.object({
    acao: z.literal("mudar_dia"),
    dia: ymdSchema,
    motivo: motivoSchema("mudar_dia").or(z.literal("")).default(""),
    detalhe: detalheSchema,
  }),
  z.object({
    acao: z.literal("cancelar"),
    motivo: motivoSchema("cancelar").or(z.literal("")).default(""),
    detalhe: detalheSchema,
  }),
  z.object({ acao: z.literal("reativar") }),
]);

export type AlteracaoMetaInput = z.infer<typeof alteracaoMetaSchema>;

export const encerrarDiaSchema = z.object({
  justificativaHorario: z.string().trim().max(2000).default(""),
});

export type CreateMetaInput = z.infer<typeof createMetaSchema>;
export type UpdateMetaInput = z.infer<typeof updateMetaSchema>;

export function statusMetaLabel(s: StatusMeta): string {
  return STATUS_META.find((x) => x.value === s)?.label ?? s;
}

export function estaEncerrado(d: Pick<DiaExpediente, "encerradoEm"> | null | undefined): boolean {
  return Boolean(d?.encerradoEm);
}

/** A meta ficou para trás: a tela oferece observação e plano de ação (opcionais). */
export function exigePlano(s: StatusMeta): boolean {
  return s === "parcial" || s === "nao_realizado";
}

// ------------------------------------------------------------------ meta de vários dias

/** O último dia da meta: o `diaFim`, ou o próprio dia na meta de um dia só. */
export function fimDaMeta(m: Pick<Meta, "dia" | "diaFim">): Ymd {
  return m.diaFim && m.diaFim > m.dia ? m.diaFim : m.dia;
}

/** A meta dura mais de um dia. */
export function ehVariosDias(m: Pick<Meta, "dia" | "diaFim">): boolean {
  return fimDaMeta(m) !== m.dia;
}

/** A meta está no dia: de `dia` a `fimDaMeta`, inclusive. */
export function metaNoDia(m: Pick<Meta, "dia" | "diaFim">, dia: Ymd): boolean {
  return dia >= m.dia && dia <= fimDaMeta(m);
}

/**
 * Na meta de vários dias, o dia ainda não é o último: ela aparece "em andamento"
 * e o resultado não é pedido. Na de um dia só, nunca; na cancelada também não —
 * ela aparece riscada em todos os dias dela.
 */
export function emAndamentoNoDia(m: Pick<Meta, "dia" | "diaFim" | "status">, dia: Ymd): boolean {
  return m.status !== "cancelada" && metaNoDia(m, dia) && dia < fimDaMeta(m);
}
