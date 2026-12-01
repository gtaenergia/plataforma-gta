import { capacidadeDe } from "@/lib/capacidade/motor";
import { diaDaSemana, fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import type { ConfigCapacidade } from "@/lib/capacidade/types";
import { fatiarPorDia, minutosNoIntervalo } from "@/lib/tracker/dias";
import { duracaoMin, formatarDuracao, type TimeEntry } from "@/lib/tracker/types";
import {
  MOTIVO_ENGANO,
  exigePlano,
  motivoAlteracaoLabel,
  motivoExterno,
  statusMetaLabel,
  type AlteracaoPlano,
  type ItemPlano,
  type Meta,
  type MotivoAlteracao,
  type PlanoSemana,
  type Ymd,
} from "./types";

/**
 * Regras do Expediente — módulo PURO, como o motor de capacidade: nada aqui lê
 * relógio, banco ou sessão. É o que deixa a mesma validação rodar na tela (para
 * apontar o que falta antes do clique) e na rota (para não confiar na tela).
 */

// ------------------------------------------------------------------ jornada

/**
 * Folga aceita entre o apontado e a jornada antes de exigir justificativa.
 *
 * Sem ela, quem encerra com 7h52 de 8h teria de justificar oito minutos — e a
 * justificativa que se escreve todo dia por obrigação deixa de ser lida.
 */
export const TOLERANCIA_HORARIO_MIN = 15;

/**
 * Jornada esperada da pessoa no dia, em minutos, segundo o Planejamento.
 * Fim de semana, feriado e dia fora da jornada valem 0: trabalhar neles não
 * exige justificativa de nada.
 */
export function jornadaDoDia(config: ConfigCapacidade, email: string, dia: Ymd): number {
  if (config.feriados.includes(dia)) return 0;
  const cap = capacidadeDe(config, email);
  return cap.diasUteis.includes(diaDaSemana(dia)) ? cap.minutosPorDia : 0;
}

export function exigeJustificativaHorario(minutosApontados: number, minutosJornada: number): boolean {
  return minutosApontados + TOLERANCIA_HORARIO_MIN < minutosJornada;
}

// ------------------------------------------------------------------ horário

/**
 * Início e fim de um dia de calendário num fuso, como instantes ISO.
 *
 * O servidor roda em UTC e a equipe trabalha em São Paulo: `new Date(ano, mês,
 * dia)` no servidor marcaria a meia-noite três horas antes, e o turno das 21h
 * cairia no dia seguinte. O deslocamento vem do próprio `Intl`, e não de um
 * "-03:00" fixo, para continuar certo se o horário de verão voltar.
 */
export function limitesDoDia(dia: Ymd, timeZone = "America/Sao_Paulo"): { desde: string; ate: string } {
  return { desde: meiaNoiteEm(dia, timeZone).toISOString(), ate: meiaNoiteEm(proximoDia(dia), timeZone).toISOString() };
}

function proximoDia(dia: Ymd): Ymd {
  const [y, m, d] = dia.split("-").map(Number);
  const r = new Date(Date.UTC(y, m - 1, d + 1));
  return r.toISOString().slice(0, 10);
}

/** Minutos a somar ao UTC para chegar à hora local do fuso, naquele instante. */
function deslocamentoMin(instante: Date, timeZone: string): number {
  const nome =
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
      .formatToParts(instante)
      .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(nome);
  if (!m) return 0; // "GMT" puro: o próprio UTC
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0));
}

function meiaNoiteEm(dia: Ymd, timeZone: string): Date {
  const [y, m, d] = dia.split("-").map(Number);
  const utc = Date.UTC(y, m - 1, d);
  // O deslocamento depende do instante; mede-se de novo no palpite para o caso
  // de a mudança de horário cair justamente na virada.
  const palpite = utc - deslocamentoMin(new Date(utc), timeZone) * 60000;
  return new Date(utc - deslocamentoMin(new Date(palpite), timeZone) * 60000);
}

/**
 * O dia de calendário de um instante em São Paulo — o caminho inverso de
 * `limitesDoDia`, com o mesmo deslocamento tirado do `Intl`.
 *
 * É a régua do vínculo entre lançamento e meta: o turno que começa às 22h em
 * São Paulo já é 01h UTC do dia seguinte, e o dia do servidor ligaria essas
 * horas à meta de amanhã. "" quando o instante é inválido.
 */
export function diaEmSaoPaulo(iso: string, timeZone = "America/Sao_Paulo"): Ymd {
  const instante = new Date(iso);
  if (Number.isNaN(instante.getTime())) return "";
  return new Date(instante.getTime() + deslocamentoMin(instante, timeZone) * 60000).toISOString().slice(0, 10);
}

/** Minutos apontados dentro de [desde, ate). Mesma conta do total do Apontamentos. */
export function minutosApontados(
  entradas: Pick<TimeEntry, "inicio" | "fim">[],
  desde: string,
  ate: string,
  agora: Date = new Date(),
): number {
  const de = new Date(desde);
  const a = new Date(ate);
  return entradas.reduce((s, e) => s + minutosNoIntervalo(e, de, a, agora), 0);
}

export interface Intervalo {
  inicio: Date;
  fim: Date;
}

/**
 * Os intervalos trabalhados num dia local — a antiga coluna "Horário"
 * ("07:32 – 11:50 · 19:13 – 20:55").
 *
 * Lançamentos encostados viram um intervalo só: trocar de tarefa no cronômetro
 * fecha um lançamento e abre outro no mesmo segundo, e a pessoa não parou de
 * trabalhar por isso. O total NÃO sai da união, e sim da soma das fatias — é o
 * número que o Apontamentos mostra para o mesmo dia, e os dois não podem
 * discordar.
 */
export function intervalosDoDia(
  entradas: Pick<TimeEntry, "inicio" | "fim">[],
  dia: Ymd,
  agora: Date = new Date(),
): { intervalos: Intervalo[]; minutos: number } {
  const fatias = entradas.flatMap((e) => fatiarPorDia(e, agora)).filter((f) => f.dia === dia);
  const minutos = fatias.reduce((s, f) => s + f.min, 0);
  const ordenadas = fatias.map((f) => ({ inicio: f.inicio, fim: f.fim })).sort((a, b) => a.inicio.getTime() - b.inicio.getTime());

  const intervalos: Intervalo[] = [];
  for (const f of ordenadas) {
    const ultimo = intervalos[intervalos.length - 1];
    // Um minuto de folga: o lançamento manual grava 10:00 e o seguinte 10:00,
    // mas o cronômetro guarda segundos e pode deixar um vão de instantes.
    if (ultimo && f.inicio.getTime() <= ultimo.fim.getTime() + 60000) {
      if (f.fim > ultimo.fim) ultimo.fim = f.fim;
    } else {
      intervalos.push({ inicio: f.inicio, fim: f.fim });
    }
  }
  return { intervalos, minutos };
}

/** "07:32 – 11:50 · 19:13 – 20:55" */
export function textoIntervalos(intervalos: Intervalo[]): string {
  const hora = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return intervalos.map((i) => `${hora(i.inicio)} – ${hora(i.fim)}`).join(" · ");
}

// ------------------------------------------------------------------ horas por meta

/** Por que o lançamento não pode ser ligado à meta, no formato da resposta da rota. */
export interface RecusaVinculo {
  status: 409 | 422;
  error: string;
}

/**
 * O lançamento pode ser ligado a esta meta? null = pode.
 *
 * - Mesmo dono: a meta é a declaração de uma pessoa sobre o dia dela, e horas
 *   de outra pessoa ali inflariam o realizado de quem não as trabalhou.
 * - Mesmo dia, pelo INÍCIO do lançamento em São Paulo: são as metas daquele dia
 *   que as horas cumprem. Para lançar na meta de quinta, primeiro se traz a
 *   meta para hoje.
 * - Meta não cancelada: horas numa meta cancelada contariam como trabalho
 *   naquilo que a própria pessoa declarou que não ia acontecer. Menos quando o
 *   lançamento já é dela (`jaVinculada`) e só o início muda: as horas apontadas
 *   antes do cancelamento continuam da meta, e corrigir o horário delas não é
 *   ligar horas novas. Sem isso, a correção exigiria desvincular as horas, ou
 *   reativar e cancelar de novo, com registros a mais nas alterações.
 * - Dia aberto: o relatório enviado no encerramento não pode mudar depois sem
 *   que o dia seja reaberto — e a reabertura avisa quem acompanha de novo.
 */
export function conferirVinculoMeta(e: {
  meta: Pick<Meta, "usuarioEmail" | "dia" | "status">;
  donoEmail: string;
  inicio: string;
  diaEncerrado: boolean;
  jaVinculada?: boolean;
}): RecusaVinculo | null {
  if (e.meta.usuarioEmail.trim().toLowerCase() !== e.donoEmail.trim().toLowerCase()) {
    return { status: 422, error: "A meta escolhida pertence a outra pessoa." };
  }
  const dia = diaEmSaoPaulo(e.inicio);
  if (!dia) return { status: 422, error: "Informe um início válido para o lançamento." };
  if (dia !== e.meta.dia) {
    return {
      status: 422,
      error:
        `A meta escolhida é de ${fmtDiaMes(e.meta.dia)}; o lançamento começa em ${fmtDiaMes(dia)}. ` +
        "Escolha uma meta do dia ou deixe sem meta.",
    };
  }
  if (e.meta.status === "cancelada" && !e.jaVinculada) return { status: 409, error: "Esta meta foi cancelada." };
  if (e.diaEncerrado) {
    return {
      status: 409,
      error: `O expediente de ${fmtDiaMes(e.meta.dia)} está encerrado. Reabra-o para vincular horas às metas dele.`,
    };
  }
  return null;
}

/**
 * Minutos apontados em cada meta, pela duração INTEIRA do lançamento.
 *
 * Não se corta na meia-noite: o vínculo é decidido pelo início, então o plantão
 * das 22h às 2h ligado à meta de segunda vale 4h nela. Repartir em fatias
 * deixaria as duas horas da madrugada sem meta nenhuma.
 */
export function minutosPorMeta(
  entradas: Pick<TimeEntry, "metaId" | "inicio" | "fim">[],
  agora: Date = new Date(),
): Map<string, number> {
  const porMeta = new Map<string, number>();
  for (const e of entradas) {
    if (!e.metaId) continue;
    porMeta.set(e.metaId, (porMeta.get(e.metaId) ?? 0) + duracaoMin(e, agora));
  }
  return porMeta;
}

/**
 * Minutos do dia que não estão em nenhuma meta DESTE dia — o "Fora das metas".
 *
 * Sai das fatias do dia, como o total do Horário, para os dois números falarem
 * da mesma régua. Lançamento ligado a meta de outro dia (a madrugada do plantão
 * iniciado na véspera) entra aqui: não pertence a nenhuma meta deste dia.
 */
export function minutosForaDasMetas(
  entradas: Pick<TimeEntry, "metaId" | "inicio" | "fim">[],
  dia: Ymd,
  idsDoDia: ReadonlySet<string>,
  agora: Date = new Date(),
): number {
  return entradas
    .filter((e) => !e.metaId || !idsDoDia.has(e.metaId))
    .flatMap((e) => fatiarPorDia(e, agora))
    .filter((f) => f.dia === dia)
    .reduce((s, f) => s + f.min, 0);
}

/**
 * O "Fora das metas" do cartão Horário, ou null quando não há o que mostrar.
 *
 * Só aparece no dia em que algum lançamento já está ligado a uma meta dele.
 * Antes disso — e em todo o histórico anterior ao vínculo — o número seria o
 * dia inteiro, e um "Fora das metas: 8h" em cada dia antigo diria que a pessoa
 * trabalhou fora do que planejou, quando só não havia como ligar as horas.
 *
 * `semMeta` diz se parte desses minutos é de lançamento SEM meta, os únicos que
 * a tela oferece vincular: a madrugada do turno ligado à meta da véspera também
 * está fora deste dia, mas já tem meta, e "vincular" ali desfaria um vínculo
 * certo.
 */
export function foraDasMetasDoDia(
  entradas: Pick<TimeEntry, "metaId" | "inicio" | "fim">[],
  dia: Ymd,
  metasDoDia: Pick<Meta, "id">[],
  agora: Date = new Date(),
): { minutos: number; semMeta: boolean } | null {
  const ids = new Set(metasDoDia.map((m) => m.id));
  if (!entradas.some((e) => e.metaId && ids.has(e.metaId))) return null;
  const minutos = minutosForaDasMetas(entradas, dia, ids, agora);
  if (minutos <= 0) return null;
  const semMeta = entradas
    .filter((e) => !e.metaId)
    .flatMap((e) => fatiarPorDia(e, agora))
    .some((f) => f.dia === dia && f.min > 0);
  return { minutos, semMeta };
}

/**
 * Por que a meta com horas não pode ser excluída — a rota recusa com este texto,
 * e a tela o mostra sem ir ao servidor. Excluída, ela deixava os lançamentos
 * ligados a um id que não existe: as horas sumiam das metas do dia, do resumo e
 * da semana, e não entravam no "Fora das metas" com o atalho para vinculá-las.
 * O caminho é cancelar: a meta fica, riscada e com o motivo, e as horas com ela.
 */
export const RECUSA_EXCLUIR_META_COM_HORAS =
  "Esta meta tem horas apontadas. Para retirá-la, use Cancelar meta e informe o motivo.";

/**
 * Por que a meta do planejamento já fixo não pode ser excluída: sumir sem rastro
 * é justamente a lacuna que o registro de alterações fecha.
 */
export const RECUSA_EXCLUIR_META_DO_PLANO =
  "Esta meta faz parte do planejamento enviado. Use Cancelar meta e informe o motivo.";

/**
 * Por que a meta com o cronômetro correndo nela não é cancelada: o lançamento
 * em andamento continuaria somando horas na meta cancelada, que não recebe
 * horas — a regra do vínculo só alcança o lançamento novo. A rota recusa com
 * este texto, e a tela o mostra antes de a pessoa confirmar.
 */
export const RECUSA_CANCELAR_COM_CRONOMETRO = "Pare o cronômetro desta meta antes de cancelá-la.";

/**
 * A meta de hoje que continua a de um lançamento, para o Retomar: a própria,
 * se o lançamento é de hoje, ou a cópia reprogramada para hoje a partir dela.
 *
 * Sem nenhuma das duas, a atividade é retomada sem meta: a meta de ontem seria
 * recusada pelo servidor, e escolher outra pela descrição seria um vínculo que
 * ninguém declarou. Só a cópia DIRETA é reconhecida: a lista é a de hoje, e o
 * elo com uma meta mais antiga da cadeia passaria pela cópia intermediária,
 * que não está nela.
 */
export function metaParaRetomar<M extends Pick<Meta, "id" | "origemId">>(metaId: string | undefined, metasDeHoje: M[]): M | undefined {
  if (!metaId) return undefined;
  return metasDeHoje.find((m) => m.id === metaId) ?? metasDeHoje.find((m) => m.origemId === metaId);
}

// ------------------------------------------------------------------ encerramento

export interface Pendencia {
  /** Meta a que a pendência se refere; null = o dia como um todo. */
  metaId: string | null;
  /**
   * "horario" = falta a justificativa de horário — a tela abre o campo.
   * "cronometro" = o cronômetro da meta ainda corre — some quando a tela o para.
   */
  campo?: "horario" | "cronometro";
  mensagem: string;
}

export interface EntradaValidacao {
  dia: Ymd;
  metas: Meta[];
  minutosApontados: number;
  minutosJornada: number;
  justificativaHorario: string;
  /** Dias da pessoa já encerrados — não podem receber meta reprogramada. */
  diasEncerrados: ReadonlySet<Ymd>;
  /** Metas deste dia com o cronômetro em andamento. */
  metasEmAndamento?: ReadonlySet<string>;
  /**
   * Dia da cópia já trabalhada (ver `copiaTrabalhada`) de cada meta, pelo id da
   * meta de ORIGEM. Essa cópia não sai do lugar no reencerramento.
   */
  copiasTrabalhadas?: ReadonlyMap<string, Ymd>;
}

/** Nome curto da meta para as mensagens: a descrição inteira estouraria o alerta. */
function nomeDaMeta(m: Meta): string {
  const d = m.descricao.trim();
  return `“${d.length > 60 ? `${d.slice(0, 57)}…` : d}”`;
}

/**
 * O que ainda impede o encerramento. Lista vazia = pode encerrar.
 *
 * Devolve TODAS as pendências de uma vez, e não a primeira: corrigir uma, clicar
 * e descobrir a próxima, cinco vezes seguidas, é o que faz alguém desistir de
 * encerrar pela plataforma e voltar para o WhatsApp.
 */
export function validarEncerramento(e: EntradaValidacao): Pendencia[] {
  const p: Pendencia[] = [];
  if (e.metas.length === 0) {
    p.push({ metaId: null, mensagem: "Registre ao menos uma meta antes de encerrar o expediente." });
  }

  for (const m of e.metas) {
    const nome = nomeDaMeta(m);
    // O encerramento fotografa as horas do dia. Com o cronômetro correndo, a
    // meta continuaria a somar horas depois do relatório enviado — e parar o
    // cronômetro mais tarde gravaria o fim num dia que já não aceita mudança.
    if (e.metasEmAndamento?.has(m.id)) {
      p.push({ metaId: m.id, campo: "cronometro", mensagem: `Pare o cronômetro da meta ${nome} antes de encerrar o expediente.` });
    }
    if (m.status === "pendente") {
      p.push({ metaId: m.id, mensagem: `Indique se a meta ${nome} foi concluída, parcial ou não realizada.` });
      continue;
    }
    // A cancelada já tem desfecho e motivo, registrados no cancelamento.
    if (m.status === "cancelada") continue;
    if (!exigePlano(m.status)) continue;

    if (!m.observacao.trim()) {
      p.push({ metaId: m.id, mensagem: `Informe na observação o motivo de a meta ${nome} não ter sido concluída.` });
    }
    if (!m.planoAcao.trim()) {
      p.push({ metaId: m.id, mensagem: `Descreva o plano de ação da meta ${nome}.` });
    }
    if (!m.encaminhamento) {
      p.push({ metaId: m.id, mensagem: `Indique se a meta ${nome} será reprogramada ou se aguarda terceiro.` });
    } else if (m.encaminhamento === "reprogramar") {
      const diaDaCopia = e.copiasTrabalhadas?.get(m.id);
      if (!m.reprogramadaPara) {
        p.push({ metaId: m.id, mensagem: `Informe a nova data da meta ${nome}.` });
      } else if (m.reprogramadaPara <= e.dia) {
        p.push({ metaId: m.id, mensagem: `A nova data da meta ${nome} precisa ser posterior a ${fmtDiaMes(e.dia)}.` });
      } else if (diaDaCopia) {
        // A cópia trabalhada fica onde está (ver `planejarReprogramacoes`).
        // Aceitar outra data deixaria a meta de origem — e o relatório enviado
        // — apontando um dia, com a cópia em outro. Na data da própria cópia,
        // o dia encerrado não pesa: nada vai ser criado nele.
        if (diaDaCopia !== m.reprogramadaPara) {
          p.push({
            metaId: m.id,
            mensagem: `A meta ${nome} já foi trabalhada em ${fmtDiaMes(diaDaCopia)}. Mantenha a reprogramação para essa data.`,
          });
        }
      } else if (e.diasEncerrados.has(m.reprogramadaPara)) {
        p.push({
          metaId: m.id,
          mensagem: `O dia ${fmtDiaMes(m.reprogramadaPara)} já foi encerrado. Escolha outra data para a meta ${nome}.`,
        });
      }
    }
  }

  if (exigeJustificativaHorario(e.minutosApontados, e.minutosJornada) && !e.justificativaHorario.trim()) {
    p.push({
      metaId: null,
      campo: "horario",
      mensagem:
        `O horário apontado (${formatarDuracao(e.minutosApontados)}) ficou abaixo da jornada ` +
        `(${formatarDuracao(e.minutosJornada)}). Justifique em Observações de horário.`,
    });
  }
  return p;
}

// ------------------------------------------------------------------ reprogramação

export type NovaMeta = Omit<Meta, "id" | "criadoEm" | "atualizadoEm">;

export interface PlanoReprogramacao {
  criar: NovaMeta[];
  mover: { id: string; dia: Ymd }[];
  remover: string[];
}

/**
 * A cópia reprogramada em que a pessoa já trabalhou: classificada (ou
 * cancelada), ou com horas apontadas ou registro de alteração (`trabalhadas`,
 * ids das cópias). O encerramento valida e reprograma com a MESMA régua — senão
 * aceitaria uma data que o plano não aplica.
 */
export function copiaTrabalhada(copia: Pick<Meta, "id" | "status">, trabalhadas: ReadonlySet<string>): boolean {
  return copia.status !== "pendente" || trabalhadas.has(copia.id);
}

/**
 * O que fazer nos dias seguintes quando um dia é encerrado.
 *
 * Cada meta reprogramada ganha UMA cópia pendente no dia escolhido. O dia pode
 * ser reaberto e encerrado de novo — com a data trocada, ou com a meta
 * reclassificada como concluída —, então a função compara o que deveria existir
 * com as cópias que já existem, em vez de criar outra a cada encerramento.
 *
 * Uma cópia em que a pessoa já trabalhou nunca é movida nem apagada: ali já há
 * registro de outro dia, e ele vale mais que a correção de um encerramento
 * antigo. "Trabalhou" é ter classificado a cópia OU ter horas apontadas nela
 * OU tê-la remanejado pela rota de alteração (`trabalhadas`, ids das cópias):
 * a cópia ainda pendente em que o cronômetro já correu era apagada no
 * reencerramento, e as horas ficavam ligadas a uma meta que não existia mais; a
 * que a pessoa levou para outro dia voltaria sozinha para o dia antigo.
 *
 * A meta cancelada não gera cópia (não exige plano) e apaga a cópia intacta.
 */
export function planejarReprogramacoes(
  metasDoDia: Meta[],
  copiasExistentes: Meta[],
  trabalhadas: ReadonlySet<string> = new Set(),
): PlanoReprogramacao {
  const plano: PlanoReprogramacao = { criar: [], mover: [], remover: [] };
  const copiaDe = new Map(copiasExistentes.map((c) => [c.origemId, c]));

  for (const m of metasDoDia) {
    const copia = copiaDe.get(m.id);
    const intacta = copia !== undefined && !copiaTrabalhada(copia, trabalhadas);
    const reprograma = exigePlano(m.status) && m.encaminhamento === "reprogramar" && Boolean(m.reprogramadaPara);

    if (!reprograma) {
      if (copia && intacta) plano.remover.push(copia.id);
      continue;
    }
    if (!copia) {
      plano.criar.push({
        usuarioEmail: m.usuarioEmail,
        dia: m.reprogramadaPara,
        // Vai para o topo do dia: é a pendência herdada, e na planilha era a
        // primeira coisa que se escrevia na manhã seguinte.
        ordem: 0,
        descricao: m.descricao,
        tarefaId: m.tarefaId,
        status: "pendente",
        observacao: "",
        motivo: "",
        planoAcao: "",
        encaminhamento: "",
        reprogramadaPara: "",
        origemId: m.id,
        reprogramadaDe: m.dia,
        reprogramacoes: m.reprogramacoes + 1,
      });
    } else if (intacta && copia.dia !== m.reprogramadaPara) {
      plano.mover.push({ id: copia.id, dia: m.reprogramadaPara });
    }
  }
  return plano;
}

// ------------------------------------------------------------------ resumo

export interface ResumoDia {
  /** As metas em jogo: sem as canceladas, que saíram do dia com motivo. */
  total: number;
  completas: number;
  parciais: number;
  naoRealizadas: number;
  pendentes: number;
  /** Canceladas, sem as "Lançada por engano" — essas não contam em nada. */
  canceladas: number;
  reprogramadas: number;
  aguardando: number;
}

/**
 * Cada status conta só no seu ramo. Um status desconhecido não cai em
 * "pendentes" por omissão: inflaria o denominador de "X de Y metas concluídas"
 * na semana e no painel sem nenhum erro visível.
 */
export function resumirMetas(metas: Meta[]): ResumoDia {
  const r: ResumoDia = { total: 0, completas: 0, parciais: 0, naoRealizadas: 0, pendentes: 0, canceladas: 0, reprogramadas: 0, aguardando: 0 };
  for (const m of metas) {
    if (m.status === "cancelada") {
      if (m.motivo !== MOTIVO_ENGANO) r.canceladas++;
      continue;
    }
    if (m.status === "completo") r.completas++;
    else if (m.status === "parcial") r.parciais++;
    else if (m.status === "nao_realizado") r.naoRealizadas++;
    else if (m.status === "pendente") r.pendentes++;
    else continue;
    r.total++;
    if (exigePlano(m.status) && m.encaminhamento === "reprogramar") r.reprogramadas++;
    if (exigePlano(m.status) && m.encaminhamento === "aguardando") r.aguardando++;
  }
  return r;
}

/** "1 cancelada" / "2 canceladas" — a concordância das partes dos avisos e das telas. */
export function contagem(n: number, singular: string, plural: string): string {
  return n === 1 ? `1 ${singular}` : `${n} ${plural}`;
}

/** "3 de 4 metas concluídas" — com a concordância certa para 1. */
export function textoCumprimento(r: ResumoDia): string {
  if (r.total === 0) return "Nenhuma meta registrada";
  return r.total === 1
    ? `${r.completas} de 1 meta concluída`
    : `${r.completas} de ${r.total} metas concluídas`;
}

/**
 * Título e mensagem do aviso enviado a quem acompanha a equipe.
 *
 * As alterações no planejamento não têm aviso próprio (decisão de 26/10): elas
 * entram aqui, cada parte só quando há o que contar — sem nenhuma, o texto é o
 * mesmo de antes. As canceladas saem das próprias metas do dia; `extras` traz o
 * que a rota apura fora delas (ver `alteracoesEmOutrosDias` e `naoPlanejada`).
 */
export function textoNotificacao(
  nome: string,
  dia: Ymd,
  metas: Meta[],
  minutosApontadosDia: number,
  minutosJornada: number,
  reencerramento: boolean,
  extras: { alteracoes?: number; naoPlanejadas?: number } = {},
): { titulo: string; mensagem: string } {
  const r = resumirMetas(metas);
  const partes = [`${fmtDiaMes(dia)} · ${textoCumprimento(r)}`];
  if (r.parciais) partes.push(r.parciais === 1 ? "1 parcial" : `${r.parciais} parciais`);
  if (r.naoRealizadas) partes.push(r.naoRealizadas === 1 ? "1 não realizada" : `${r.naoRealizadas} não realizadas`);
  if (r.canceladas) partes.push(contagem(r.canceladas, "cancelada", "canceladas"));
  if (extras.alteracoes) partes.push(contagem(extras.alteracoes, "alteração no planejamento", "alterações no planejamento"));
  if (extras.naoPlanejadas) partes.push(contagem(extras.naoPlanejadas, "não planejada", "não planejadas"));
  partes.push(
    minutosJornada > 0
      ? `${formatarDuracao(minutosApontadosDia)} apontadas de ${formatarDuracao(minutosJornada)} de jornada`
      : `${formatarDuracao(minutosApontadosDia)} apontadas`,
  );
  return {
    titulo: `${reencerramento ? "Expediente atualizado" : "Expediente encerrado"}: ${nome}`,
    mensagem: partes.join(" · ") + ".",
  };
}

/**
 * O relatório do dia em texto corrido, para colar no grupo do WhatsApp durante a
 * transição. Os asteriscos são o negrito do WhatsApp.
 *
 * `minutosPorMeta` (de `minutosPorMeta`) acrescenta "(2h 10min)" à meta que
 * recebeu horas. A meta sem horas fica sem o parêntese, e não com "(0min)":
 * no grupo, um zero ao lado de "Completo" se lê como acusação, e a meta pode
 * ter sido cumprida antes de o cronômetro existir.
 *
 * As alterações no planejamento entram só quando existem, para o texto do dia
 * sem nenhuma continuar idêntico ao de antes: o motivo da cancelada, a marca
 * "Não planejada" (`naoPlanejadas`, ids) e as metas que a pessoa levou deste dia
 * para outros (`levadas`, de `levadasDoDia`) — sem elas, quem lê o grupo veria
 * menos metas do que as planejadas e nenhuma explicação.
 */
export function textoResumo(opts: {
  nome: string;
  dia: Ymd;
  diaSemana: string;
  metas: Meta[];
  horario: string;
  minutosApontadosDia: number;
  justificativaHorario: string;
  minutosPorMeta?: ReadonlyMap<string, number>;
  naoPlanejadas?: ReadonlySet<string>;
  levadas?: LevadaDoDia[];
}): string {
  const linhas = [`*Expediente — ${opts.nome} — ${fmtDiaMes(opts.dia)} (${opts.diaSemana})*`];
  linhas.push(`Horário: ${opts.horario || "sem lançamentos"} (${formatarDuracao(opts.minutosApontadosDia)})`);
  if (opts.justificativaHorario.trim()) linhas.push(`Observações de horário: ${opts.justificativaHorario.trim()}`);
  linhas.push("", "*Metas*");
  for (const m of opts.metas) {
    const min = opts.minutosPorMeta?.get(m.id) ?? 0;
    const cancelada = m.status === "cancelada";
    linhas.push(
      `• ${m.descricao} — ${statusMetaLabel(m.status)}${min > 0 ? ` (${formatarDuracao(min)})` : ""}` +
        (cancelada && m.motivo ? ` · ${motivoAlteracaoLabel(m.motivo)}` : "") +
        (!cancelada && opts.naoPlanejadas?.has(m.id) ? " · Não planejada" : ""),
    );
    if (m.observacao.trim()) linhas.push(`  Observação: ${m.observacao.trim()}`);
    if (exigePlano(m.status) && m.planoAcao.trim()) {
      const quando =
        m.encaminhamento === "reprogramar" && m.reprogramadaPara
          ? ` (reprogramada para ${fmtDiaMes(m.reprogramadaPara)})`
          : m.encaminhamento === "aguardando"
            ? " (aguardando terceiro)"
            : "";
      linhas.push(`  Plano de ação: ${m.planoAcao.trim()}${quando}`);
    }
  }
  for (const l of opts.levadas ?? []) {
    linhas.push(`• ${l.descricao} — Levada para ${fmtDiaMes(l.para)}${l.motivo ? ` · ${motivoAlteracaoLabel(l.motivo)}` : ""}`);
    if (l.detalhe.trim()) linhas.push(`  Detalhe: ${l.detalhe.trim()}`);
  }
  return linhas.join("\n");
}

// ------------------------------------------------------------------ planejamento da semana

/** Segunda-feira da semana que contém o dia — a semana do Expediente vai de segunda a domingo. */
export function segundaDe(dia: Ymd): Ymd {
  const dow = diaDaSemana(dia); // 0 = domingo
  return somarDias(dia, dow === 0 ? -6 : 1 - dow);
}

/**
 * As "Demandas" da semana — o cabeçalho da planilha —, tiradas das tarefas
 * vinculadas às metas, na ordem em que aparecem. Não existe cadastro à parte:
 * uma lista digitada separadamente das metas desatualiza no primeiro ajuste do
 * dia, e passa a dizer uma coisa enquanto as metas dizem outra. A meta
 * cancelada não é demanda da semana.
 */
export function demandasDaSemana(
  metas: Pick<Meta, "dia" | "ordem" | "criadoEm" | "tarefaId" | "status">[],
  tarefas: { id: string; titulo: string }[],
): string[] {
  const titulo = new Map(tarefas.map((t) => [t.id, t.titulo]));
  const vistos = new Set<string>();
  const nomes: string[] = [];
  for (const m of porDiaEOrdem(metas.filter((x) => x.status !== "cancelada"))) {
    const nome = m.tarefaId ? titulo.get(m.tarefaId) : undefined;
    if (!nome || vistos.has(m.tarefaId)) continue;
    vistos.add(m.tarefaId);
    nomes.push(nome);
  }
  return nomes;
}

/** "A, B e C" — e, passando de `max`, "A, B, C e mais 2". */
function listar(nomes: string[], max = 3): string {
  if (nomes.length <= 1) return nomes.join("");
  if (nomes.length > max) return `${nomes.slice(0, max).join(", ")} e mais ${nomes.length - max}`;
  return `${nomes.slice(0, -1).join(", ")} e ${nomes[nomes.length - 1]}`;
}

/**
 * Título e mensagem do aviso de planejamento enviado a quem acompanha a equipe.
 *
 * `desdeOEnvio` só chega no reenvio com a referência já fixa: é o que mudou
 * desde o planejado, dito no próprio aviso, porque o reenvio é o único momento
 * em que quem acompanha olha o plano de novo. Só as partes com contagem entram.
 */
export function textoPlanejamento(
  nome: string,
  semana: Ymd,
  metas: Pick<Meta, "dia" | "status">[],
  demandas: string[],
  reenvio: boolean,
  desdeOEnvio?: ComparacaoReferencia | null,
): { titulo: string; mensagem: string } {
  const vigentes = metas.filter((m) => m.status !== "cancelada");
  const dias = new Set(vigentes.map((m) => m.dia)).size;
  const partes = [
    `${fmtDiaMes(semana)} a ${fmtDiaMes(somarDias(semana, 6))}`,
    `${vigentes.length === 1 ? "1 meta" : `${vigentes.length} metas`} em ${dias === 1 ? "1 dia" : `${dias} dias`}`,
  ];
  if (demandas.length) partes.push(`Demandas: ${listar(demandas)}`);
  if (desdeOEnvio) {
    const c = desdeOEnvio;
    const mudancas = [
      c.canceladas.length ? contagem(c.canceladas.length, "cancelada", "canceladas") : "",
      c.remanejadas.length ? contagem(c.remanejadas.length, "remanejada", "remanejadas") : "",
      c.levadasParaForaDaSemana.length
        ? contagem(c.levadasParaForaDaSemana.length, "levada para outra semana", "levadas para outras semanas")
        : "",
      c.naoPlanejadas.length ? contagem(c.naoPlanejadas.length, "não planejada", "não planejadas") : "",
    ].filter(Boolean);
    if (mudancas.length) partes.push(`Desde o envio: ${listar(mudancas, mudancas.length)}`);
  }
  return {
    titulo: `${reenvio ? "Planejamento atualizado" : "Planejamento da semana"}: ${nome}`,
    mensagem: partes.join(" · ") + ".",
  };
}

/** Ordem de exibição das metas de um dia: herdadas no topo, depois a ordem de criação. */
export function ordenarMetas(metas: Meta[]): Meta[] {
  return [...metas].sort((a, b) => a.ordem - b.ordem || (a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0));
}

/** A semana em ordem: por dia e, no dia, como `ordenarMetas`. */
function porDiaEOrdem<M extends Pick<Meta, "dia" | "ordem" | "criadoEm">>(metas: M[]): M[] {
  return [...metas].sort(
    (a, b) =>
      (a.dia < b.dia ? -1 : a.dia > b.dia ? 1 : 0) ||
      a.ordem - b.ordem ||
      (a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0),
  );
}

// ------------------------------------------------------------------ referência do planejamento

/**
 * Decisão de 26/10: a meta planejada que não foi concluída por força maior
 * (motivo `externo`: cancelada, levada para fora da semana ou classificada com
 * esse motivo) sai do denominador do cumprimento do planejado — e a quantidade
 * que saiu aparece sempre ao lado. Numa constante, para que voltar atrás seja
 * trocar um valor, e não reescrever a conta.
 */
export const FORCA_MAIOR_SAI_DA_CONTA = true;

type ReferenciaDaSemana = Pick<PlanoSemana, "semana" | "referenciaEm" | "itens">;
type RegistroDaMeta = Pick<AlteracaoPlano, "metaId" | "noPlano">;

const porCriacao = <A extends Pick<AlteracaoPlano, "criadoEm">>(a: A, b: A) =>
  a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0;

/**
 * Último dia em que o plano ainda está "em montagem": o maior entre o dia do
 * envio, em São Paulo, e a segunda-feira da semana.
 *
 * Até o fim desse dia, o que se ajusta entra na referência sem pedir nada — a
 * meta esquecida às 8h15 não vira imprevisto. Fixar no instante do envio
 * puniria o esquecimento; refazer a cada reenvio apagaria a comparação entre o
 * planejado e o realizado. Também é o primeiro dia que a referência cobre: os
 * dias anteriores ao envio não foram planejados (ver `fotografarSemana`).
 */
export function fimDaMontagem(plano: Pick<PlanoSemana, "semana" | "referenciaEm">): Ymd {
  const envio = diaEmSaoPaulo(plano.referenciaEm);
  return envio > plano.semana ? envio : plano.semana;
}

/** A referência existe e já não muda: a partir daqui, as alterações pedem motivo. */
export function referenciaFixa(plano: Pick<PlanoSemana, "semana" | "referenciaEm"> | null | undefined, hoje: Ymd): boolean {
  if (!plano?.referenciaEm) return false;
  return hoje > fimDaMontagem(plano);
}

/**
 * A cadeia de origem da meta dentro da semana: a meta de que ela é a cópia
 * reprogramada, a origem dessa, e assim por diante. Para na primeira origem que
 * não está em `metasDaSemana` — a de outra semana responde à referência dela.
 */
export function origensNaSemana(meta: Pick<Meta, "origemId">, metasDaSemana: Pick<Meta, "id" | "origemId">[]): string[] {
  const porId = new Map(metasDaSemana.map((m) => [m.id, m]));
  const ids: string[] = [];
  for (let o = porId.get(meta.origemId); o && !ids.includes(o.id); o = porId.get(o.origemId)) ids.push(o.id);
  return ids;
}

/**
 * Os itens da referência: as metas não canceladas de hoje em diante, com a
 * descrição e a tarefa daquele momento. Quem envia na quarta-feira não
 * transforma segunda e terça em "planejado".
 *
 * A cópia reprogramada só entra quando a origem ficou antes de hoje (a herdada
 * de terça, para quem envia na quarta). Com a origem também na fotografia, as
 * duas são a mesma demanda: o "Memorial" parcial na segunda, reprogramado para
 * terça no encerramento da segunda, viraria dois itens para uma meta só. A
 * origem a representa, e `cumprimentoDoPlanejado` segue dela até a cópia.
 */
export function fotografarSemana(metasDaSemana: Meta[], hoje: Ymd): ItemPlano[] {
  const candidatas = metasDaSemana.filter((m) => m.status !== "cancelada" && m.dia >= hoje);
  const ids = new Set(candidatas.map((m) => m.id));
  const fotografadas = candidatas.filter((m) => !origensNaSemana(m, metasDaSemana).some((id) => ids.has(id)));
  return porDiaEOrdem(fotografadas).map((m) => ({
    metaId: m.id,
    dia: m.dia,
    descricao: m.descricao,
    tarefaId: m.tarefaId,
  }));
}

/** Mesma referência, item por item — para não regravar a semana à toa. */
export function mesmosItens(a: ItemPlano[], b: ItemPlano[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => x.metaId === b[i].metaId && x.dia === b[i].dia && x.descricao === b[i].descricao && x.tarefaId === b[i].tarefaId)
  );
}

/**
 * A meta faz parte do planejamento já fixo: está na referência da semana dela,
 * ou já tem um registro feito com ela no plano (`noPlano`). A meta planejada
 * para quinta e levada para a semana seguinte continua sendo planejada lá.
 *
 * O mesmo vale para a cópia reprogramada de uma meta do plano (`origens`, ver
 * `origensNaSemana`): ela é a continuação que o cumprimento do planejado segue.
 * Sem isso, o "Laudo" parcial na terça e reprogramado para quarta podia ter a
 * continuação excluída, ou levada para a semana seguinte, sem motivo nenhum.
 * `alteracoes` precisa trazer os registros das origens também.
 */
export function estaNoPlano(
  meta: Pick<Meta, "id">,
  plano: ReferenciaDaSemana | null | undefined,
  hoje: Ymd,
  alteracoes: RegistroDaMeta[],
  origens: readonly string[] = [],
): boolean {
  const cadeia = [meta.id, ...origens];
  if (alteracoes.some((a) => a.noPlano && cadeia.includes(a.metaId))) return true;
  return plano ? referenciaFixa(plano, hoje) && plano.itens.some((i) => cadeia.includes(i.metaId)) : false;
}

/**
 * O dia em que a meta foi planejada — voltar a ele dispensa o motivo. "" = a
 * meta não está no planejamento fixo.
 *
 * Fora da referência da semana atual (a meta veio de outra semana), vale o dia
 * de onde partiu o primeiro registro feito com ela no plano: depois que a
 * referência fixa, a meta só muda de dia pela rota de alteração, que sempre
 * registra.
 */
export function diaPlanejado(
  meta: Pick<Meta, "id">,
  plano: ReferenciaDaSemana | null | undefined,
  hoje: Ymd,
  alteracoes: Pick<AlteracaoPlano, "metaId" | "noPlano" | "diaDe" | "criadoEm">[],
): Ymd | "" {
  const item = plano && referenciaFixa(plano, hoje) ? plano.itens.find((i) => i.metaId === meta.id) : undefined;
  if (item) return item.dia;
  const primeiro = alteracoes.filter((a) => a.metaId === meta.id && a.noPlano).sort(porCriacao)[0];
  return primeiro?.diaDe ?? "";
}

/**
 * Fora da referência e não herdada: a meta incluída depois do envio, num dia que
 * a referência cobre. A cópia reprogramada é a pendência de outro dia, e a meta
 * com registro no plano veio planejada de outro dia — nenhuma das duas é
 * imprevisto.
 */
function incluidaDepois(meta: Pick<Meta, "id" | "dia" | "origemId">, plano: ReferenciaDaSemana, alteracoes: RegistroDaMeta[]): boolean {
  if (meta.dia < fimDaMontagem(plano) || meta.origemId) return false;
  if (plano.itens.some((i) => i.metaId === meta.id)) return false;
  return !alteracoes.some((a) => a.metaId === meta.id && a.noPlano);
}

/**
 * A marca "Não planejada": a meta incluída depois que a referência fixou,
 * reconhecida sozinha, sem pergunta a mais na inclusão. Semana sem referência
 * ou ainda em montagem não tem imprevisto.
 *
 * O status não entra: quem soma decide se conta a cancelada (o aviso e a
 * comparação não contam — ela já aparece como cancelada).
 */
export function naoPlanejada(
  meta: Pick<Meta, "id" | "dia" | "origemId">,
  plano: ReferenciaDaSemana | null | undefined,
  hoje: Ymd,
  alteracoes: RegistroDaMeta[],
): boolean {
  if (!plano || !referenciaFixa(plano, hoje)) return false;
  return incluidaDepois(meta, plano, alteracoes);
}

/** Por que a meta não pode ser excluída — o caminho, nos dois casos, é cancelar. */
export type ProtecaoMeta = "planejamento" | "horas";

/**
 * A meta só sai pelo cancelamento, com motivo: a do planejamento fixo (sumir sem
 * rastro é a lacuna que o registro fecha) e a que tem horas (elas ficariam
 * ligadas a uma meta que não existe). null = pode ser excluída.
 */
export function metaProtegida(
  meta: Pick<Meta, "id">,
  plano: ReferenciaDaSemana | null | undefined,
  hoje: Ymd,
  alteracoes: RegistroDaMeta[],
  temHoras: boolean,
  origens: readonly string[] = [],
): ProtecaoMeta | null {
  if (estaNoPlano(meta, plano, hoje, alteracoes, origens)) return "planejamento";
  return temHoras ? "horas" : null;
}

export interface MudancaDoPlano {
  item: ItemPlano;
  /** O último registro que explica a mudança; null = movida pelo reencerramento de outro dia. */
  alteracao: AlteracaoPlano | null;
  motivo: MotivoAlteracao | "";
  detalhe: string;
}

export interface Remanejada extends MudancaDoPlano {
  de: Ymd;
  para: Ymd;
}

export interface ComparacaoReferencia {
  /** Itens cancelados, sem os "Lançada por engano". Motivo e detalhe são os da meta. */
  canceladas: (MudancaDoPlano & { meta: Meta })[];
  /** Itens que estão na semana, mas em outro dia. */
  remanejadas: (Remanejada & { meta: Meta })[];
  /** Itens levados para fora da semana — o destino vem do registro. */
  levadasParaForaDaSemana: Remanejada[];
  /** Metas incluídas depois do envio, sem as canceladas. */
  naoPlanejadas: Meta[];
  /**
   * Itens cuja meta deixou de existir sem registro. Só acontece quando o
   * reencerramento de um dia anterior desfaz a cópia herdada; saem da conta.
   */
  retiradas: ItemPlano[];
}

const ultimoRegistro = (alteracoes: AlteracaoPlano[], metaId: string, tipo: AlteracaoPlano["tipo"]) =>
  alteracoes.filter((a) => a.metaId === metaId && a.tipo === tipo).sort(porCriacao).pop() ?? null;

/**
 * O que mudou desde o planejado. `alteracoes` são os registros da semana (ver
 * `listAlteracoes`: o que saiu dela e o que entrou nela).
 *
 * Ficam de fora: "Lançada por engano", que sai de todos os números, e a volta
 * ao dia planejado — a meta que foi e voltou está onde foi planejada.
 */
export function compararComReferencia(
  plano: ReferenciaDaSemana,
  metasDaSemana: Meta[],
  alteracoes: AlteracaoPlano[],
): ComparacaoReferencia {
  const c: ComparacaoReferencia = { canceladas: [], remanejadas: [], levadasParaForaDaSemana: [], naoPlanejadas: [], retiradas: [] };
  if (!plano.referenciaEm) return c;
  const porId = new Map(metasDaSemana.map((m) => [m.id, m]));

  for (const item of plano.itens) {
    const meta = porId.get(item.metaId);
    const mudanca = ultimoRegistro(alteracoes, item.metaId, "mudanca_dia");
    if (!meta) {
      if (mudanca?.diaPara) {
        c.levadasParaForaDaSemana.push({
          item, alteracao: mudanca, motivo: mudanca.motivo, detalhe: mudanca.detalhe, de: item.dia, para: mudanca.diaPara,
        });
      } else {
        c.retiradas.push(item);
      }
      continue;
    }
    if (meta.status === "cancelada") {
      if (meta.motivo === MOTIVO_ENGANO) continue;
      c.canceladas.push({
        item, meta, alteracao: ultimoRegistro(alteracoes, meta.id, "cancelamento"), motivo: meta.motivo, detalhe: meta.observacao,
      });
      continue;
    }
    if (meta.dia !== item.dia) {
      c.remanejadas.push({
        item, meta, alteracao: mudanca, motivo: mudanca?.motivo ?? "", detalhe: mudanca?.detalhe ?? "", de: item.dia, para: meta.dia,
      });
    }
  }

  // A continuação dos itens — as cópias reprogramadas deles dentro da semana —
  // também é o planejado (ver `estaNoPlano`): cancelada ou levada a outro dia,
  // ela aparece aqui como o próprio item apareceria, e o painel e o reenvio
  // contam a mesma coisa. O dia planejado da cópia é o de onde partiu o primeiro
  // registro feito com ela no plano; sem registro, ela está onde a
  // reprogramação a pôs — e a que o reencerramento moveu não foi alterada por
  // ninguém.
  const ids = new Set(plano.itens.map((i) => i.metaId));
  const continuacoes = metasDaSemana.filter((m) => !ids.has(m.id) && origensNaSemana(m, metasDaSemana).some((id) => ids.has(id)));
  for (const copia of porDiaEOrdem(continuacoes)) {
    const planejadoEm = alteracoes.filter((a) => a.metaId === copia.id && a.noPlano).sort(porCriacao)[0]?.diaDe ?? copia.dia;
    const item: ItemPlano = { metaId: copia.id, dia: planejadoEm, descricao: copia.descricao, tarefaId: copia.tarefaId };
    if (copia.status === "cancelada") {
      if (copia.motivo === MOTIVO_ENGANO) continue;
      c.canceladas.push({
        item, meta: copia, alteracao: ultimoRegistro(alteracoes, copia.id, "cancelamento"), motivo: copia.motivo, detalhe: copia.observacao,
      });
    } else if (copia.dia !== planejadoEm) {
      const mudanca = ultimoRegistro(alteracoes, copia.id, "mudanca_dia");
      c.remanejadas.push({
        item, meta: copia, alteracao: mudanca, motivo: mudanca?.motivo ?? "", detalhe: mudanca?.detalhe ?? "", de: planejadoEm, para: copia.dia,
      });
    }
  }

  c.naoPlanejadas =porDiaEOrdem(metasDaSemana.filter((m) => m.status !== "cancelada" && incluidaDepois(m, plano, alteracoes)));
  return c;
}

export interface CumprimentoPlanejado {
  /** Itens da referência na conta: sem os "Lançada por engano" e sem os retirados. */
  planejadas: number;
  /** Entregues dentro da semana — no dia planejado, em outro dia ou pela cópia reprogramada. */
  concluidas: number;
  /** Não concluídas por força maior. Saem do denominador com `FORCA_MAIOR_SAI_DA_CONTA`. */
  desconsideradas: number;
  /** O denominador: o "9" de "7 de 9". */
  base: number;
  /** As desconsideradas, por motivo. */
  porMotivo: Partial<Record<MotivoAlteracao, number>>;
}

/** O que aconteceu com um item do planejado até agora — ver `desfechosDoPlanejado`. */
export interface DesfechoPlanejado {
  /** O item da referência: o dia e a descrição como foram planejados. */
  item: ItemPlano;
  /**
   * A meta em que o item está agora: a própria ou a última cópia reprogramada
   * dentro da semana. null = levada para fora da semana (destino em `levadaPara`).
   */
  desfecho: Meta | null;
  /** Os ids da cadeia na semana, da meta planejada à última cópia. Vazio quando levada para fora. */
  cadeia: string[];
  /** Alguma meta da cadeia ficou Completo — no dia planejado, em outro dia ou pela cópia. */
  concluida: boolean;
  /** O dia da meta da cadeia que ficou Completo; "" se não concluída. */
  concluidaEm: Ymd | "";
  /** O destino fora da semana; "" quando o item continua nela. */
  levadaPara: Ymd | "";
  /** O motivo que vale para a força maior: o do desfecho não concluído, ou o do registro da saída. */
  motivo: MotivoAlteracao | "";
  /** Não concluída por motivo externo: sai do denominador com `FORCA_MAIOR_SAI_DA_CONTA`. */
  desconsiderada: boolean;
}

/**
 * Item a item, o que aconteceu com o planejado da semana — a base do
 * cumprimento do planejado e da exportação "planejado x realizado". Vale a
 * própria meta ou a cópia reprogramada dela (a cadeia inteira dentro da semana)
 * ficar Completo, em qualquer dia.
 *
 * Ficam fora, como dos números: os itens "Lançada por engano" e os retirados
 * (a meta sumiu sem registro). null = semana sem referência.
 */
export function desfechosDoPlanejado(
  plano: ReferenciaDaSemana | null | undefined,
  metasDaSemana: Meta[],
  alteracoes: AlteracaoPlano[],
): DesfechoPlanejado[] | null {
  if (!plano?.referenciaEm) return null;
  const porId = new Map(metasDaSemana.map((m) => [m.id, m]));
  // A cópia "Lançada por engano" não continua a cadeia: era a duplicata.
  const copiaDe = new Map(
    metasDaSemana.filter((m) => m.origemId && !(m.status === "cancelada" && m.motivo === MOTIVO_ENGANO)).map((m) => [m.origemId, m]),
  );
  const ids = new Set(plano.itens.map((i) => i.metaId));
  const desfechos: DesfechoPlanejado[] = [];

  for (const item of plano.itens) {
    const meta = porId.get(item.metaId);
    // A cópia cuja origem também é item já conta no item da origem, que segue a
    // cadeia até ela. `fotografarSemana` não fotografa mais as duas, mas a
    // referência gravada antes disso pode ter ambas — e a conta não pode passar
    // a dizer "8 de 8" para 7 demandas.
    if (meta && origensNaSemana(meta, metasDaSemana).some((id) => ids.has(id))) continue;
    if (!meta) {
      const mudanca = ultimoRegistro(alteracoes, item.metaId, "mudanca_dia");
      if (!mudanca?.diaPara) continue; // retirada: sai da conta
      desfechos.push({
        item, desfecho: null, cadeia: [], concluida: false, concluidaEm: "", levadaPara: mudanca.diaPara,
        motivo: mudanca.motivo, desconsiderada: !!mudanca.motivo && motivoExterno(mudanca.motivo),
      });
      continue;
    }
    if (meta.status === "cancelada" && meta.motivo === MOTIVO_ENGANO) continue;
    let desfecho = meta;
    const cadeia = [meta.id];
    for (let copia = copiaDe.get(meta.id); copia && !cadeia.includes(copia.id); copia = copiaDe.get(copia.id)) {
      cadeia.push(copia.id);
      desfecho = copia;
    }
    const completa = cadeia.map((id) => porId.get(id)).find((m) => m?.status === "completo");
    const motivo = desfecho.status === "cancelada" || exigePlano(desfecho.status) ? desfecho.motivo : "";
    desfechos.push({
      item, desfecho, cadeia, concluida: !!completa, concluidaEm: completa?.dia ?? "", levadaPara: "",
      motivo, desconsiderada: !completa && !!motivo && motivoExterno(motivo),
    });
  }
  return desfechos;
}

/**
 * Cumprimento do planejado: das metas da referência, quantas foram entregues na
 * semana (ver `desfechosDoPlanejado`).
 *
 * A não concluída por motivo externo — cancelada, levada para fora da semana ou
 * classificada com esse motivo no desfecho — é desconsiderada. Concluída nunca
 * é descontada, então o resultado não passa de 100%. null = semana sem
 * referência: sem o planejado, não há o que cumprir.
 *
 * O total da equipe soma `concluidas` e `base` de cada pessoa; média de
 * percentuais daria à semana de uma meta o peso da de vinte.
 */
export function cumprimentoDoPlanejado(
  plano: ReferenciaDaSemana | null | undefined,
  metasDaSemana: Meta[],
  alteracoes: AlteracaoPlano[],
): CumprimentoPlanejado | null {
  const desfechos = desfechosDoPlanejado(plano, metasDaSemana, alteracoes);
  if (!desfechos) return null;
  const r: CumprimentoPlanejado = { planejadas: desfechos.length, concluidas: 0, desconsideradas: 0, base: 0, porMotivo: {} };
  for (const d of desfechos) {
    if (d.concluida) r.concluidas++;
    else if (d.desconsiderada && d.motivo) {
      r.desconsideradas++;
      r.porMotivo[d.motivo] = (r.porMotivo[d.motivo] ?? 0) + 1;
    }
  }
  r.base = r.planejadas - (FORCA_MAIOR_SAI_DA_CONTA ? r.desconsideradas : 0);
  return r;
}

/**
 * Quando a alteração foi registrada em relação ao dia planejado, em São Paulo:
 * com antecedência, no próprio dia ou depois dele — o "depois" é o que pede
 * atenção de quem acompanha.
 */
export function antecedencia(alteracao: Pick<AlteracaoPlano, "criadoEm">, diaPlanejado: Ymd): "antes" | "no_dia" | "depois" {
  const dia = diaEmSaoPaulo(alteracao.criadoEm);
  return dia < diaPlanejado ? "antes" : dia === diaPlanejado ? "no_dia" : "depois";
}

/**
 * Quantas metas de OUTROS dias a pessoa alterou no dia — o "2 alterações no
 * planejamento" do aviso de encerramento e da coluna Planejamento do painel. As
 * metas que estão no dia ficam de fora: a cancelada já aparece como "1
 * cancelada", e as demais estão na conta do dia.
 *
 * Só contam os registros feitos com a meta no planejamento fixo (`noPlano`),
 * como na seção "Alterações no planejamento": o ajuste da montagem, a semana
 * nunca enviada e a meta não planejada mudam de dia livremente. Vale o último
 * registro de cada meta: cancelar e reativar no mesmo dia não mudou nada, a
 * meta que foi e voltou ao dia planejado (`diaPlanejadoDe`, ver `diaPlanejado`)
 * está onde foi planejada, e "Lançada por engano" fica fora de todos os números.
 */
export function alteracoesEmOutrosDias(
  registrosDoDia: AlteracaoPlano[],
  idsDoDia: ReadonlySet<string>,
  diaPlanejadoDe: (metaId: string) => Ymd | "" = () => "",
): number {
  const ultimo = new Map<string, AlteracaoPlano>();
  for (const a of registrosDoDia.filter((x) => x.noPlano).sort(porCriacao)) ultimo.set(a.metaId, a);
  let n = 0;
  for (const a of ultimo.values()) {
    if (idsDoDia.has(a.metaId) || a.tipo === "reativacao" || a.motivo === MOTIVO_ENGANO) continue;
    if (a.tipo === "mudanca_dia" && a.diaPara === diaPlanejadoDe(a.metaId)) continue;
    n++;
  }
  return n;
}

// ------------------------------------------------------------------ o planejado nas telas

/** O que as telas dizem de uma meta em relação ao planejado — ver `situacaoNoPlano`. */
export interface SituacaoNoPlano {
  /** No planejamento fixo: só sai pelo cancelamento, e a mudança de dia pede motivo. */
  noPlano: boolean;
  /** "" = fora do planejamento fixo. Voltar a ele dispensa o motivo. */
  diaPlanejado: Ymd | "";
  naoPlanejada: boolean;
  /** A descrição planejada, quando a atual é outra. "" = a mesma, ou meta fora da referência. */
  planejadoComo: string;
  /** Fora do dia planejado: de onde veio, e o motivo do último registro da mudança. */
  remanejada: { de: Ymd; motivo: MotivoAlteracao | "" } | null;
  /** O registro do cancelamento em vigor — é dele o horário de "registrada às 09:12". */
  cancelamento: AlteracaoPlano | null;
}

/**
 * Tudo o que o dia, a semana e o planejamento mostram de uma meta em relação ao
 * planejado, numa conta só: as três telas precisam dizer a mesma coisa da mesma
 * meta, e cada uma juntando `estaNoPlano`, `diaPlanejado` e `naoPlanejada` por
 * conta própria era uma chance de discordarem.
 *
 * `alteracoes` pode trazer os registros de outras metas: só os desta e os das
 * origens dela contam. `metasDaSemana` dá a cadeia de origem (ver
 * `origensNaSemana`) — sem ela, a cópia de uma meta do plano pareceria fora dele.
 */
export function situacaoNoPlano(
  meta: Meta,
  plano: ReferenciaDaSemana | null | undefined,
  hoje: Ymd,
  alteracoes: AlteracaoPlano[],
  metasDaSemana: Pick<Meta, "id" | "origemId">[] = [],
): SituacaoNoPlano {
  const origens = origensNaSemana(meta, metasDaSemana);
  const registros = alteracoes.filter((a) => a.metaId === meta.id || origens.includes(a.metaId));
  const noPlano = estaNoPlano(meta, plano, hoje, registros, origens);
  const planejado = noPlano ? diaPlanejado(meta, plano, hoje, registros) : "";
  const item = plano && referenciaFixa(plano, hoje) ? plano.itens.find((i) => i.metaId === meta.id) : undefined;
  return {
    noPlano,
    diaPlanejado: planejado,
    naoPlanejada: naoPlanejada(meta, plano, hoje, registros),
    planejadoComo: item && item.descricao !== meta.descricao ? item.descricao : "",
    remanejada:
      planejado && meta.dia !== planejado
        ? { de: planejado, motivo: ultimoRegistro(registros, meta.id, "mudanca_dia")?.motivo ?? "" }
        : null,
    cancelamento: meta.status === "cancelada" ? ultimoRegistro(registros, meta.id, "cancelamento") : null,
  };
}

/** Uma meta que a pessoa levou do dia para outro — ver `levadasDoDia`. */
export interface LevadaDoDia {
  metaId: string;
  /** A descrição no momento da mudança: a meta pode ter sido reescrita depois. */
  descricao: string;
  para: Ymd;
  motivo: MotivoAlteracao | "";
  detalhe: string;
}

/**
 * As metas que saíram do dia pela mudança de dia e não voltaram a ele. Vale a
 * última saída de cada meta: a que foi para quinta e depois para sexta saiu
 * deste dia uma vez só. Sem esta lista, o relatório do dia mostraria menos metas
 * do que as planejadas, sem dizer para onde foram as outras.
 */
export function levadasDoDia(dia: Ymd, alteracoes: AlteracaoPlano[], idsDoDia: ReadonlySet<string>): LevadaDoDia[] {
  const saida = new Map<string, AlteracaoPlano>();
  for (const a of [...alteracoes].sort(porCriacao)) {
    if (a.tipo === "mudanca_dia" && a.diaDe === dia && a.diaPara) saida.set(a.metaId, a);
  }
  return [...saida.values()]
    .filter((a) => !idsDoDia.has(a.metaId))
    .map((a) => ({ metaId: a.metaId, descricao: a.descricao, para: a.diaPara, motivo: a.motivo, detalhe: a.detalhe }));
}

/**
 * "Planejado: 9 metas · 7 concluídas · 2 alteradas por força maior · 3 não
 * planejadas (4h 20min)" — a linha da semana abaixo dos indicadores. As partes
 * de força maior e de imprevisto só aparecem com contagem; as horas dos
 * imprevistos, só quando houve horas neles. É essa a medida real da força maior.
 */
export function textoPlanejado(
  c: Pick<CumprimentoPlanejado, "planejadas" | "concluidas" | "desconsideradas">,
  naoPlanejadas: number,
  minutosNaoPlanejadas: number,
): string {
  const partes = [`Planejado: ${contagem(c.planejadas, "meta", "metas")}`, contagem(c.concluidas, "concluída", "concluídas")];
  if (c.desconsideradas) partes.push(contagem(c.desconsideradas, "alterada por força maior", "alteradas por força maior"));
  if (naoPlanejadas) {
    partes.push(
      contagem(naoPlanejadas, "não planejada", "não planejadas") +
        (minutosNaoPlanejadas > 0 ? ` (${formatarDuracao(minutosNaoPlanejadas)})` : ""),
    );
  }
  return partes.join(" · ");
}
