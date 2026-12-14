import { getTrackerStore } from "@/lib/tracker/store";
import { duracaoMin } from "@/lib/tracker/types";
import { users } from "@/lib/users/store";
import { getExpedienteStore } from "./store";
import { fimDaMeta, type Meta, type StatusMeta } from "./types";

/**
 * O histórico de metas de uma tarefa: toda meta do Expediente vinculada a ela,
 * com quem a lançou, o resultado e as horas apontadas. É o que a página da
 * tarefa mostra — o caminho do trabalho, dia a dia, que antes só existia
 * abrindo o expediente de cada pessoa em cada data.
 *
 * Quem vê o quê segue a regra do próprio Expediente (`GET /api/expediente`): as
 * metas da própria pessoa, sempre; as de outra, só com `tracker.ver_equipe`. O
 * que fica de fora é contado em `ocultas`, para a página dizer que existe.
 *
 * SOMENTE SERVIDOR (lê os stores).
 */

export interface MetaDaTarefa {
  id: string;
  dia: string;
  /** O último dia; igual a `dia` na meta de um dia só. */
  fim: string;
  descricao: string;
  status: StatusMeta;
  observacao: string;
  usuarioEmail: string;
  usuarioNome: string;
  /** Minutos apontados na meta; o cronômetro em andamento conta até o instante da consulta. */
  minutos: number;
  /** Há um cronômetro correndo nesta meta. */
  cronometrando: boolean;
}

export interface HistoricoDaTarefa {
  /** Da mais recente para a mais antiga. */
  metas: MetaDaTarefa[];
  /** Soma das metas listadas. */
  totalMin: number;
  /** Metas de outras pessoas que quem consulta não pode ver. */
  ocultas: number;
}

const mesmoEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Mais recente primeiro: pelo início, depois pelo último dia e pela criação. */
function maisRecentePrimeiro(a: Meta, b: Meta): number {
  if (a.dia !== b.dia) return a.dia < b.dia ? 1 : -1;
  const [fa, fb] = [fimDaMeta(a), fimDaMeta(b)];
  if (fa !== fb) return fa < fb ? 1 : -1;
  return a.criadoEm < b.criadoEm ? 1 : a.criadoEm > b.criadoEm ? -1 : 0;
}

export async function historicoDeMetasDaTarefa(
  tarefaId: string,
  quem: { email: string; podeVerEquipe: boolean },
  agora: Date = new Date(),
): Promise<HistoricoDaTarefa> {
  const todas = await getExpedienteStore().listMetasDaTarefa(tarefaId);
  const visiveis = todas.filter((m) => quem.podeVerEquipe || mesmoEmail(m.usuarioEmail, quem.email)).sort(maisRecentePrimeiro);
  if (visiveis.length === 0) return { metas: [], totalMin: 0, ocultas: todas.length };

  const [lancamentos, usuarios] = await Promise.all([
    getTrackerStore().listDasMetas(visiveis.map((m) => m.id)),
    (await users()).list(),
  ]);
  const minutos = new Map<string, number>();
  const cronometrando = new Set<string>();
  for (const e of lancamentos) {
    if (!e.metaId) continue;
    minutos.set(e.metaId, (minutos.get(e.metaId) ?? 0) + duracaoMin(e, agora));
    if (!e.fim) cronometrando.add(e.metaId);
  }
  const nome = new Map(usuarios.map((u) => [u.email.trim().toLowerCase(), u.name]));

  const metas = visiveis.map((m) => ({
    id: m.id,
    dia: m.dia,
    fim: fimDaMeta(m),
    descricao: m.descricao,
    status: m.status,
    observacao: m.observacao,
    usuarioEmail: m.usuarioEmail,
    usuarioNome: nome.get(m.usuarioEmail.trim().toLowerCase()) ?? m.usuarioEmail,
    minutos: minutos.get(m.id) ?? 0,
    cronometrando: cronometrando.has(m.id),
  }));
  return { metas, totalMin: metas.reduce((s, m) => s + m.minutos, 0), ocultas: todas.length - visiveis.length };
}
