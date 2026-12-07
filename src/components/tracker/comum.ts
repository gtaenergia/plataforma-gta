"use client";

import { useCallback, useEffect, useState } from "react";
import type { Tone } from "@/components/ui";
import { diaDaSemana, fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { RECUSA_CANCELAR_COM_CRONOMETRO, ordenarMetas } from "@/lib/expediente/regras";
import {
  ehYmdReal,
  estaEncerrado,
  fimDaMeta,
  metaNoDia,
  type AlteracaoPlano,
  type DiaExpediente,
  type Meta,
  type PlanoSemana,
  type StatusMeta,
} from "@/lib/expediente/types";
import type { TimeEntry } from "@/lib/tracker/types";

/** Helpers de data e busca compartilhados pelas abas do Tracker. */

/** Segunda-feira 00:00 LOCAL da semana que contém `d`. */
export function segundaDaSemana(d: Date): Date {
  const r = new Date(d);
  r.setHours(0, 0, 0, 0);
  const diaSemana = r.getDay(); // 0=dom ... 6=sáb
  r.setDate(r.getDate() + (diaSemana === 0 ? -6 : 1 - diaSemana));
  return r;
}

export function addDias(d: Date, n: number): Date {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

/** Primeiro dia do mês de `d`, 00:00 local. */
export function inicioDoMes(d: Date): Date {
  const r = new Date(d.getFullYear(), d.getMonth(), 1);
  r.setHours(0, 0, 0, 0);
  return r;
}

/**
 * "2026-08-01" no fuso LOCAL. Mora em `lib/tracker/dias.ts` junto com a
 * repartição por dia — as duas coisas precisam concordar sobre onde o dia
 * começa, e uma cópia aqui era uma chance a mais de discordarem.
 */
export { ymdLocal } from "@/lib/tracker/dias";

/** "01/08" */
export function fmtCurta(d: Date): string {
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
}

export const DIA_SEMANA = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];
export const DIA_SEMANA_CURTO = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

/**
 * Monta início e fim a partir de uma data + dois horários.
 *
 * Quando o fim é menor ou igual ao início, entende que o turno VIROU A
 * MEIA-NOITE e joga o fim para o dia seguinte (23:00 → 01:00 = 2h). Sem isso
 * um plantão noturno era rejeitado, porque os dois horários usavam a mesma data.
 *
 * Devolve `viraDia` para a tela poder avisar o que foi entendido — assim um
 * erro de digitação (15:00 → 13:00) não vira silenciosamente um lançamento de
 * 22 horas.
 */
export function montarPeriodo(data: string, hInicio: string, hFim: string):
  { inicio: Date; fim: Date; viraDia: boolean } | null {
  const inicio = new Date(`${data}T${hInicio}`);
  const fim = new Date(`${data}T${hFim}`);
  if (Number.isNaN(inicio.getTime()) || Number.isNaN(fim.getTime())) return null;
  const viraDia = fim <= inicio;
  if (viraDia) fim.setDate(fim.getDate() + 1);
  return { inicio, fim, viraDia };
}

/** "01:23:45" — cronômetro ao vivo, precisão de segundo. */
export function formatarHMS(totalSeg: number): string {
  const h = Math.floor(totalSeg / 3600);
  const m = Math.floor((totalSeg % 3600) / 60);
  const s = totalSeg % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

/** "8,5h" — para eixos e totais compactos. */
export function horasDecimais(min: number): string {
  return (min / 60).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "h";
}

export interface Usuario {
  email: string;
  name: string;
}

/**
 * Busca lançamentos de um intervalo. `recarregar` permite atualizar a lista
 * depois de criar/editar/excluir sem remontar o componente.
 */
export function useEntradas(desde: Date, ate: Date, usuario: string) {
  const [entradas, setEntradas] = useState<TimeEntry[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  const desdeISO = desde.toISOString();
  const ateISO = ate.toISOString();

  const recarregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const qs = new URLSearchParams({ desde: desdeISO, ate: ateISO, usuario });
      const res = await fetch(`/api/tracker?${qs}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao carregar.");
      setEntradas(data.entradas ?? []);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao carregar os lançamentos.");
    } finally {
      setCarregando(false);
    }
  }, [desdeISO, ateISO, usuario]);

  useEffect(() => {
    recarregar();
  }, [recarregar]);

  return { entradas, carregando, erro, recarregar, setEntradas };
}

/** Cor de cada status de meta — a mesma no dia, na semana e no painel da equipe. */
export const TOM_STATUS: Record<StatusMeta, Tone> = {
  pendente: "slate",
  completo: "green",
  parcial: "amber",
  nao_realizado: "red",
  // Neutra como a pendente: cancelar com motivo não é falha, e a descrição
  // riscada já distingue as duas.
  cancelada: "slate",
};

/** "Sexta-feira, 16/10" */
export function rotuloDia(dia: string): string {
  const d = new Date(`${dia}T12:00:00`);
  return `${DIA_SEMANA[d.getDay()]}, ${fmtDiaMes(dia)}`;
}

/** "Qui 29/10" — para "Qui 29/10 → Sex 30/10", onde o rótulo inteiro não cabe. */
export function rotuloDiaCurto(dia: string): string {
  return `${DIA_SEMANA_CURTO[new Date(`${dia}T12:00:00`).getDay()]} ${fmtDiaMes(dia)}`;
}

/**
 * A "Nova data" sugerida ao mudar a meta de dia: o próximo dia de segunda a
 * sexta que ainda não foi encerrado. É só o valor inicial do campo — qualquer
 * data pode ser escolhida. `encerrados` só cobre a semana carregada.
 */
export function proximoDiaUtilAberto(dia: string, encerrados: ReadonlySet<string>): string {
  for (let i = 1; i <= 14; i++) {
    const d = somarDias(dia, i);
    if (encerrados.has(d)) continue;
    if (diaDaSemana(d) >= 1 && diaDaSemana(d) <= 5) return d;
  }
  return somarDias(dia, 1);
}

/** "Seg 01/12 a Qua 03/12" — o período da meta de vários dias. */
export function textoPeriodo(meta: Pick<Meta, "dia" | "diaFim">): string {
  return `${rotuloDiaCurto(meta.dia)} a ${rotuloDiaCurto(fimDaMeta(meta))}`;
}

/** "dia 2 de 3" — em que ponto do período da meta está o dia. */
export function diaDoPeriodo(meta: Pick<Meta, "dia" | "diaFim">, dia: string): string {
  const total = diasEntre(meta.dia, fimDaMeta(meta)) + 1;
  return `dia ${diasEntre(meta.dia, dia) + 1} de ${total}`;
}

function diasEntre(de: string, ate: string): number {
  return Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86400000);
}

/** O que a tela oferece para uma meta aberta — ver `acoesDaMeta`. */
export interface AcoesDaMeta {
  /** Pendente, de hoje em diante e sem horas: pode ir para outro dia. */
  podeMudarDia: boolean;
  /** Por que a pendente não muda de dia, para o painel que só oferece cancelar. "" = muda, ou não é pendente. */
  semMudarDia: string;
  /**
   * "excluir" = sai como antes; "cancelar" = protegida, só sai com motivo; null =
   * protegida e já classificada: o caminho é o encerramento, e nenhum botão
   * promete o que o servidor vai recusar.
   */
  remover: "excluir" | "cancelar" | null;
  /**
   * Por que o cancelamento ainda não pode ser confirmado: o cronômetro corre na
   * meta. "" = pode. O botão continua lá — o painel diz o que fazer antes.
   */
  semCancelar: string;
}

/**
 * As mesmas regras da rota de alteração e do DELETE, para a tela mostrar só os
 * botões que funcionam. Com o cronômetro correndo, a meta já conta como tendo
 * horas: o lançamento em andamento é dela. O servidor confere tudo de novo.
 *
 * `temLancamento`: existe lançamento ligado à meta, ainda que de 0 min. O
 * servidor protege a meta pela EXISTÊNCIA do lançamento, e os minutos são
 * arredondados — um cronômetro parado em 10 s dava "0 min", a tela oferecia
 * Excluir e Mudar de dia, e o servidor recusava.
 */
export function acoesDaMeta(
  meta: Meta,
  noPlano: boolean,
  minutos: number,
  emAndamento: boolean,
  hoje: string,
  temLancamento = false,
): AcoesDaMeta {
  const comHoras = temLancamento || minutos > 0 || emAndamento;
  const pendente = meta.status === "pendente";
  const podeMudarDia = pendente && meta.dia >= hoje && !comHoras;
  const semMudarDia =
    !pendente || podeMudarDia
      ? ""
      : comHoras
        ? "Esta meta já tem horas apontadas e não muda de dia. Para continuar em outros dias, estenda o período dela."
        : "Metas de dias que já passaram não mudam de dia. Para continuar a meta em outros dias, estenda o período dela.";
  const protegida = noPlano || comHoras;
  return {
    podeMudarDia,
    semMudarDia,
    remover: !protegida ? "excluir" : pendente ? "cancelar" : null,
    semCancelar: pendente && emAndamento ? RECUSA_CANCELAR_COM_CRONOMETRO : "",
  };
}

export interface DadosExpediente {
  metas: Meta[];
  dias: DiaExpediente[];
  /** Envios de planejamento das semanas do período. */
  semanas: PlanoSemana[];
  /** Registro das alterações no planejamento com o dia de origem ou o de destino no período. */
  alteracoes: AlteracaoPlano[];
  /** E-mails que aparecem como linhas do painel da equipe. */
  participantes: string[];
}

const EXPEDIENTE_VAZIO: DadosExpediente = { metas: [], dias: [], semanas: [], alteracoes: [], participantes: [] };

/**
 * Metas e encerramentos de um intervalo de dias [desde, ate). Mesmo contrato do
 * `useEntradas`: `recarregar` depois de gravar, `setDados` para ajuste local.
 */
export function useExpediente(desde: string, ate: string, usuario: string) {
  const [dados, setDados] = useState<DadosExpediente>(EXPEDIENTE_VAZIO);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  /**
   * De que período são os `dados` na tela. Ao trocar de semana eles continuam
   * os da anterior até a resposta chegar, e o dia montado nesse meio-tempo
   * nascia sem o registro — a justificativa gravada não entrava no campo.
   */
  const [carregado, setCarregado] = useState("");

  const recarregar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      const qs = new URLSearchParams({ desde, ate, usuario });
      const res = await fetch(`/api/expediente?${qs}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao carregar.");
      setDados({ ...EXPEDIENTE_VAZIO, ...data });
      setCarregado(`${desde}|${ate}|${usuario}`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao carregar as metas.");
    } finally {
      setCarregando(false);
    }
  }, [desde, ate, usuario]);

  useEffect(() => {
    recarregar();
  }, [recarregar]);

  return { dados, carregando, erro, recarregar, setDados, atual: carregado === `${desde}|${ate}|${usuario}` };
}

/**
 * "Nova data" completa o bastante para gravar. O campo de data do navegador
 * passa por anos intermediários enquanto se digita (0002, 0020, 0202…): gravar
 * a cada tecla mandava esses valores e cada um voltava com "Dados inválidos.".
 * Quem os barra é a data mínima (o dia seguinte): todo ano intermediário fica
 * antes dela.
 */
export function dataCompletaParaGravar(valor: string, minimo: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(valor) && valor >= minimo;
}

interface MetasDoDia {
  /** De que pessoa e dia a resposta é — ver o comentário do hook. */
  chave: string;
  metas: Meta[];
  encerrado: boolean;
}

/**
 * As metas de UM dia de uma pessoa, para o campo "Meta" dos lançamentos.
 *
 * O dia muda enquanto a pessoa digita a data, e a resposta de um dia anterior
 * pode chegar depois da do atual. Por isso a resposta carrega a chave de quem a
 * pediu, e só vale a que bate com o dia pedido agora: sem isso, a lista podia
 * oferecer as metas de terça para um lançamento de quarta, e o servidor
 * recusaria o vínculo.
 *
 * `email` ou `dia` vazio (ou uma data incompleta) = nada a buscar. `encerrado`
 * diz se o dia já foi encerrado: as metas dele não recebem horas sem reabrir.
 */
export function useMetasDoDia(email: string, dia: string) {
  const chave = email && ehYmdReal(dia) ? `${email}|${dia}` : "";
  const [dados, setDados] = useState<MetasDoDia>({ chave: "", metas: [], encerrado: false });
  const [erro, setErro] = useState<string | null>(null);
  const [versao, setVersao] = useState(0);

  useEffect(() => {
    if (!chave) return;
    let valida = true;
    setErro(null);
    const qs = new URLSearchParams({ desde: dia, ate: somarDias(dia, 1), usuario: email });
    fetch(`/api/expediente?${qs}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error ?? "Falha ao carregar as metas do dia.");
        if (!valida) return;
        // A meta de vários dias aparece em todos os dias dela.
        const metas: Meta[] = (data.metas ?? []).filter((m: Meta) => metaNoDia(m, dia));
        const registro = (data.dias ?? []).find((d: DiaExpediente) => d.dia === dia);
        setDados({ chave, metas: ordenarMetas(metas), encerrado: estaEncerrado(registro) });
      })
      .catch((e) => {
        if (valida) setErro(e instanceof Error ? e.message : "Erro ao carregar as metas do dia.");
      });
    return () => {
      valida = false;
    };
  }, [chave, email, dia, versao]);

  const recarregar = useCallback(() => setVersao((v) => v + 1), []);
  const atual = chave !== "" && dados.chave === chave;
  return {
    metas: atual ? dados.metas : [],
    encerrado: atual && dados.encerrado,
    carregando: chave !== "" && !atual && !erro,
    erro,
    recarregar,
  };
}

/** Agrupa por uma chave e soma os minutos, maior primeiro. */
export function agruparPor(
  entradas: TimeEntry[],
  chave: (e: TimeEntry) => string,
  minutos: (e: TimeEntry) => number,
): { nome: string; min: number }[] {
  const mapa = new Map<string, number>();
  for (const e of entradas) {
    const k = chave(e) || "(sem)";
    mapa.set(k, (mapa.get(k) ?? 0) + minutos(e));
  }
  return [...mapa.entries()].map(([nome, min]) => ({ nome, min })).sort((a, b) => b.min - a.min);
}
