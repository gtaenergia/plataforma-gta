import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fimDaMeta, type AlteracaoPlano, type DiaExpediente, type Meta, type PlanoSemana, type Ymd } from "./types";
import type { NovaMeta } from "./regras";
import { PostgresExpedienteStore } from "./postgres-store";
import { getDbUrl } from "../tasks/postgres-store";

/**
 * Camada de dados do Expediente. Mesmo padrão dual-backend do Tracker:
 * `JsonExpedienteStore` em dev (data/expediente.json), Postgres em produção.
 */

export interface FiltroPeriodo {
  /** Ausente = todos os usuários (só a rota decide quem pode pedir isso). */
  usuarioEmail?: string;
  /** Intervalo de dias [desde, ate), em yyyy-mm-dd. */
  desde: Ymd;
  ate: Ymd;
  /**
   * Só em `listMetas`: inclui também a meta de vários dias que começou antes de
   * `desde` e ainda está no período. Sem isso, vale o dia de início — é o que o
   * planejado da semana (a referência) precisa.
   */
  emAndamento?: boolean;
}

/**
 * O que a edição de uma meta pode mudar. Dono, origem e contagem de adiamentos
 * não mudam. `ordem` e o status "cancelada" só são gravados pelas rotas que
 * levam a meta para outro dia ou a cancelam — o schema da edição não os aceita.
 */
export type PatchMeta = Partial<
  Pick<
    Meta,
    "dia" | "diaFim" | "ordem" | "descricao" | "tarefaId" | "status" | "motivo" | "observacao" | "planoAcao" | "encaminhamento" | "reprogramadaPara"
  >
>;

/** O registro de alteração como a rota o monta; id e horário vêm do store. */
export type NovaAlteracao = Omit<AlteracaoPlano, "id" | "criadoEm">;

export interface ExpedienteStore {
  listMetas(filtro: FiltroPeriodo): Promise<Meta[]>;
  getMeta(id: string): Promise<Meta | null>;
  /** As cópias reprogramadas das metas informadas (ver `planejarReprogramacoes`). */
  listCopias(origemIds: string[]): Promise<Meta[]>;
  /** Todas as metas ligadas à tarefa, de qualquer pessoa e de qualquer dia — o histórico na página da tarefa. */
  listMetasDaTarefa(tarefaId: string): Promise<Meta[]>;
  createMeta(data: NovaMeta): Promise<Meta>;
  updateMeta(id: string, patch: PatchMeta): Promise<Meta | null>;
  removeMeta(id: string): Promise<boolean>;
  listDias(filtro: FiltroPeriodo): Promise<DiaExpediente[]>;
  getDia(usuarioEmail: string, dia: Ymd): Promise<DiaExpediente | null>;
  /** Grava o registro do dia (cria ou substitui) — tanto o encerramento quanto a reabertura. */
  salvarDia(data: Omit<DiaExpediente, "atualizadoEm">): Promise<DiaExpediente>;
  /** Quem registrou alguma meta a partir de `desde` — as linhas do painel da equipe. */
  participantes(desde: Ymd): Promise<string[]>;
  /** Planejamentos cuja segunda-feira cai em [desde, ate). */
  listSemanas(filtro: FiltroPeriodo): Promise<PlanoSemana[]>;
  getSemana(usuarioEmail: string, semana: Ymd): Promise<PlanoSemana | null>;
  /** Grava o envio do planejamento (cria ou substitui). */
  salvarSemana(data: Omit<PlanoSemana, "atualizadoEm">): Promise<PlanoSemana>;
  /**
   * Grava a meta e o registro da alteração DE UMA VEZ: a meta movida sem o
   * registro passaria por remanejada sem motivo, e o registro sem a meta
   * contaria uma alteração que não aconteceu. null = meta não encontrada.
   */
  aplicarAlteracao(metaId: string, patch: PatchMeta, registro: NovaAlteracao): Promise<{ meta: Meta; alteracao: AlteracaoPlano } | null>;
  /**
   * Registros com o dia de origem OU o de destino em [desde, ate): cobre o que
   * saiu do período e o que entrou nele. Em ordem de registro.
   */
  listAlteracoes(filtro: FiltroPeriodo): Promise<AlteracaoPlano[]>;
  listAlteracoesDasMetas(metaIds: string[]): Promise<AlteracaoPlano[]>;
  /** Registros feitos pela pessoa no intervalo de instantes [desdeIso, ateIso). */
  listAlteracoesCriadasEntre(usuarioEmail: string, desdeIso: string, ateIso: string): Promise<AlteracaoPlano[]>;
}

interface Arquivo {
  metas: Meta[];
  dias: DiaExpediente[];
  semanas: PlanoSemana[];
  alteracoes: AlteracaoPlano[];
}

const porCriacao = (a: AlteracaoPlano, b: AlteracaoPlano) => (a.criadoEm < b.criadoEm ? -1 : a.criadoEm > b.criadoEm ? 1 : 0);

class JsonExpedienteStore implements ExpedienteStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  /**
   * Os registros gravados antes do motivo e da referência não têm esses campos:
   * aqui eles ganham os valores de "nada registrado", como o DEFAULT das
   * colunas novas no Postgres.
   */
  private readAll(): Arquivo {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const lista = <T>(x: unknown): T[] => (Array.isArray(x) ? (x as T[]) : []);
      return {
        metas: lista<Meta>(parsed?.metas).map((m) => ({ ...m, motivo: m.motivo ?? "", diaFim: m.diaFim ?? "" })),
        dias: lista<DiaExpediente>(parsed?.dias),
        semanas: lista<PlanoSemana>(parsed?.semanas).map((s) => ({
          ...s,
          itens: Array.isArray(s.itens) ? s.itens : [],
          referenciaEm: s.referenciaEm ?? "",
        })),
        alteracoes: lista<AlteracaoPlano>(parsed?.alteracoes),
      };
    } catch {
      return { metas: [], dias: [], semanas: [], alteracoes: [] };
    }
  }
  private writeAll(dados: Arquivo): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(dados, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (dados: Arquivo) => { dados: Arquivo; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { dados, result } = fn(this.readAll());
      this.writeAll(dados);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private static noPeriodo<T extends { usuarioEmail: string; dia: Ymd }>(x: T, f: FiltroPeriodo): boolean {
    return (!f.usuarioEmail || x.usuarioEmail === f.usuarioEmail) && x.dia >= f.desde && x.dia < f.ate;
  }

  async listMetas(filtro: FiltroPeriodo): Promise<Meta[]> {
    if (filtro.emAndamento) {
      return this.readAll().metas.filter(
        (m) => (!filtro.usuarioEmail || m.usuarioEmail === filtro.usuarioEmail) && m.dia < filtro.ate && fimDaMeta(m) >= filtro.desde,
      );
    }
    return this.readAll().metas.filter((m) => JsonExpedienteStore.noPeriodo(m, filtro));
  }
  async getMeta(id: string): Promise<Meta | null> {
    return this.readAll().metas.find((m) => m.id === id) ?? null;
  }
  async listCopias(origemIds: string[]): Promise<Meta[]> {
    const ids = new Set(origemIds);
    return this.readAll().metas.filter((m) => m.origemId && ids.has(m.origemId));
  }
  async listMetasDaTarefa(tarefaId: string): Promise<Meta[]> {
    if (!tarefaId) return [];
    return this.readAll().metas.filter((m) => m.tarefaId === tarefaId);
  }
  async createMeta(data: NovaMeta): Promise<Meta> {
    const now = new Date().toISOString();
    const meta: Meta = { ...data, diaFim: data.diaFim ?? "", id: crypto.randomUUID(), criadoEm: now, atualizadoEm: now };
    return this.mutate((d) => ({ dados: { ...d, metas: [...d.metas, meta] }, result: meta }));
  }
  async updateMeta(id: string, patch: PatchMeta): Promise<Meta | null> {
    return this.mutate((d) => {
      const i = d.metas.findIndex((m) => m.id === id);
      if (i < 0) return { dados: d, result: null };
      const merged: Meta = { ...d.metas[i], ...patch, id, atualizadoEm: new Date().toISOString() };
      const metas = [...d.metas];
      metas[i] = merged;
      return { dados: { ...d, metas }, result: merged };
    });
  }
  async removeMeta(id: string): Promise<boolean> {
    return this.mutate((d) => {
      const metas = d.metas.filter((m) => m.id !== id);
      return { dados: { ...d, metas }, result: metas.length !== d.metas.length };
    });
  }
  async listDias(filtro: FiltroPeriodo): Promise<DiaExpediente[]> {
    return this.readAll().dias.filter((x) => JsonExpedienteStore.noPeriodo(x, filtro));
  }
  async getDia(usuarioEmail: string, dia: Ymd): Promise<DiaExpediente | null> {
    return this.readAll().dias.find((x) => x.usuarioEmail === usuarioEmail && x.dia === dia) ?? null;
  }
  async salvarDia(data: Omit<DiaExpediente, "atualizadoEm">): Promise<DiaExpediente> {
    const registro: DiaExpediente = { ...data, atualizadoEm: new Date().toISOString() };
    return this.mutate((d) => ({
      dados: {
        ...d,
        dias: [...d.dias.filter((x) => !(x.usuarioEmail === data.usuarioEmail && x.dia === data.dia)), registro],
      },
      result: registro,
    }));
  }
  async participantes(desde: Ymd): Promise<string[]> {
    return [...new Set(this.readAll().metas.filter((m) => m.dia >= desde).map((m) => m.usuarioEmail))].sort();
  }
  async listSemanas(filtro: FiltroPeriodo): Promise<PlanoSemana[]> {
    return this.readAll().semanas.filter((s) => JsonExpedienteStore.noPeriodo({ usuarioEmail: s.usuarioEmail, dia: s.semana }, filtro));
  }
  async getSemana(usuarioEmail: string, semana: Ymd): Promise<PlanoSemana | null> {
    return this.readAll().semanas.find((s) => s.usuarioEmail === usuarioEmail && s.semana === semana) ?? null;
  }
  async salvarSemana(data: Omit<PlanoSemana, "atualizadoEm">): Promise<PlanoSemana> {
    const registro: PlanoSemana = { ...data, atualizadoEm: new Date().toISOString() };
    return this.mutate((d) => ({
      dados: {
        ...d,
        semanas: [...d.semanas.filter((s) => !(s.usuarioEmail === data.usuarioEmail && s.semana === data.semana)), registro],
      },
      result: registro,
    }));
  }
  async aplicarAlteracao(
    metaId: string,
    patch: PatchMeta,
    registro: NovaAlteracao,
  ): Promise<{ meta: Meta; alteracao: AlteracaoPlano } | null> {
    return this.mutate((d) => {
      const i = d.metas.findIndex((m) => m.id === metaId);
      if (i < 0) return { dados: d, result: null };
      const agora = new Date().toISOString();
      const meta: Meta = { ...d.metas[i], ...patch, id: metaId, atualizadoEm: agora };
      const alteracao: AlteracaoPlano = { ...registro, id: crypto.randomUUID(), criadoEm: agora };
      const metas = [...d.metas];
      metas[i] = meta;
      return { dados: { ...d, metas, alteracoes: [...d.alteracoes, alteracao] }, result: { meta, alteracao } };
    });
  }
  async listAlteracoes(filtro: FiltroPeriodo): Promise<AlteracaoPlano[]> {
    const no = (dia: string) => dia >= filtro.desde && dia < filtro.ate;
    return this.readAll()
      .alteracoes.filter((a) => (!filtro.usuarioEmail || a.usuarioEmail === filtro.usuarioEmail) && (no(a.diaDe) || no(a.diaPara)))
      .sort(porCriacao);
  }
  async listAlteracoesDasMetas(metaIds: string[]): Promise<AlteracaoPlano[]> {
    const ids = new Set(metaIds);
    return this.readAll().alteracoes.filter((a) => ids.has(a.metaId)).sort(porCriacao);
  }
  async listAlteracoesCriadasEntre(usuarioEmail: string, desdeIso: string, ateIso: string): Promise<AlteracaoPlano[]> {
    const de = new Date(desdeIso).getTime();
    const ate = new Date(ateIso).getTime();
    return this.readAll()
      .alteracoes.filter((a) => {
        const t = new Date(a.criadoEm).getTime();
        return a.usuarioEmail === usuarioEmail && t >= de && t < ate;
      })
      .sort(porCriacao);
  }
}

const g = globalThis as unknown as { __gtaExpedienteStore?: ExpedienteStore };

export function getExpedienteStore(): ExpedienteStore {
  if (!g.__gtaExpedienteStore) {
    g.__gtaExpedienteStore = getDbUrl()
      ? new PostgresExpedienteStore()
      : new JsonExpedienteStore(path.join(process.cwd(), "data", "expediente.json"));
  }
  return g.__gtaExpedienteStore;
}
