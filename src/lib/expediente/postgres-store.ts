import { createPool, type VercelPool } from "@vercel/postgres";
import crypto from "node:crypto";
import type {
  AlteracaoPlano,
  DiaExpediente,
  Encaminhamento,
  ItemPlano,
  Meta,
  MotivoAlteracao,
  PlanoSemana,
  StatusMeta,
  TipoAlteracao,
  Ymd,
} from "./types";
import type { NovaMeta } from "./regras";
import type { ExpedienteStore, FiltroPeriodo, NovaAlteracao, PatchMeta } from "./store";
import { getDbUrl } from "../tasks/postgres-store";

/**
 * Implementação Postgres do Expediente. Mesmo padrão dual-backend do Tracker.
 *
 * Os dias ficam em `text` (yyyy-mm-dd), e não em `date`: o driver converte
 * `date` em um `Date` à meia-noite do fuso do SERVIDOR, que é UTC — e a mesma
 * data lida em São Paulo volta um dia. Como texto, a comparação de strings
 * ordena igual à de datas e nada se converte no caminho.
 */

export interface MetaRow {
  id: string;
  usuario_email: string;
  dia: string;
  ordem: number;
  /** Ausente nas linhas lidas antes do ALTER rodar (ver `ensureSchema`). */
  dia_fim?: string | null;
  descricao: string;
  tarefa_id: string;
  status: string;
  observacao: string;
  /** Ausente nas linhas lidas antes do ALTER rodar (ver `ensureSchema`). */
  motivo?: string | null;
  plano_acao: string;
  encaminhamento: string;
  reprogramada_para: string;
  origem_id: string;
  reprogramada_de: string;
  reprogramacoes: number;
  criado_em: string;
  atualizado_em: string;
}

export interface AlteracaoRow {
  id: string;
  usuario_email: string;
  meta_id: string;
  tipo: string;
  dia_de: string;
  dia_para: string;
  descricao: string;
  motivo: string;
  detalhe: string;
  no_plano: boolean;
  criado_em: string;
}

export interface DiaRow {
  usuario_email: string;
  dia: string;
  encerrado_em: string | null;
  encerramentos: number;
  justificativa_horario: string;
  minutos_apontados: number;
  minutos_jornada: number;
  atualizado_em: string;
}

export interface SemanaRow {
  usuario_email: string;
  semana: string;
  enviado_em: string;
  envios: number;
  metas: number;
  /** jsonb: o driver já devolve o array. Ausente antes do ALTER. */
  itens?: unknown;
  referencia_em?: string | null;
  atualizado_em: string;
}

/** Só os itens bem formados: um jsonb editado à mão não pode derrubar a tela da semana. */
function itensDe(x: unknown): ItemPlano[] {
  if (!Array.isArray(x)) return [];
  return x
    .filter((i): i is Record<string, unknown> => Boolean(i) && typeof i === "object" && typeof i.metaId === "string")
    .map((i) => ({
      metaId: String(i.metaId),
      dia: String(i.dia ?? ""),
      descricao: String(i.descricao ?? ""),
      tarefaId: String(i.tarefaId ?? ""),
    }));
}

export const semanaDeRow = (r: SemanaRow): PlanoSemana => ({
  usuarioEmail: r.usuario_email,
  semana: r.semana,
  enviadoEm: new Date(r.enviado_em).toISOString(),
  envios: Number(r.envios ?? 0),
  metas: Number(r.metas ?? 0),
  itens: itensDe(r.itens),
  referenciaEm: r.referencia_em ? new Date(r.referencia_em).toISOString() : "",
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

export const alteracaoDeRow = (r: AlteracaoRow): AlteracaoPlano => ({
  id: r.id,
  usuarioEmail: r.usuario_email,
  metaId: r.meta_id,
  tipo: r.tipo as TipoAlteracao,
  diaDe: r.dia_de,
  diaPara: r.dia_para ?? "",
  descricao: r.descricao ?? "",
  motivo: (r.motivo ?? "") as MotivoAlteracao | "",
  detalhe: r.detalhe ?? "",
  noPlano: Boolean(r.no_plano),
  criadoEm: new Date(r.criado_em).toISOString(),
});

export const metaDeRow = (r: MetaRow): Meta => ({
  id: r.id,
  usuarioEmail: r.usuario_email,
  dia: r.dia,
  diaFim: r.dia_fim ?? "",
  ordem: Number(r.ordem ?? 0),
  descricao: r.descricao ?? "",
  tarefaId: r.tarefa_id ?? "",
  status: (r.status ?? "pendente") as StatusMeta,
  observacao: r.observacao ?? "",
  motivo: (r.motivo ?? "") as MotivoAlteracao | "",
  planoAcao: r.plano_acao ?? "",
  encaminhamento: (r.encaminhamento ?? "") as Encaminhamento,
  reprogramadaPara: r.reprogramada_para ?? "",
  origemId: r.origem_id ?? "",
  reprogramadaDe: r.reprogramada_de ?? "",
  reprogramacoes: Number(r.reprogramacoes ?? 0),
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

export const diaDeRow = (r: DiaRow): DiaExpediente => ({
  usuarioEmail: r.usuario_email,
  dia: r.dia,
  encerradoEm: r.encerrado_em ? new Date(r.encerrado_em).toISOString() : "",
  encerramentos: Number(r.encerramentos ?? 0),
  justificativaHorario: r.justificativa_horario ?? "",
  minutosApontados: Number(r.minutos_apontados ?? 0),
  minutosJornada: Number(r.minutos_jornada ?? 0),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

export class PostgresExpedienteStore implements ExpedienteStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;

  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }

  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool
        .sql`
        CREATE TABLE IF NOT EXISTS expediente_metas (
          id uuid PRIMARY KEY,
          usuario_email text NOT NULL,
          dia text NOT NULL,
          ordem integer NOT NULL DEFAULT 0,
          descricao text NOT NULL DEFAULT '',
          tarefa_id text NOT NULL DEFAULT '',
          status text NOT NULL DEFAULT 'pendente',
          observacao text NOT NULL DEFAULT '',
          plano_acao text NOT NULL DEFAULT '',
          encaminhamento text NOT NULL DEFAULT '',
          reprogramada_para text NOT NULL DEFAULT '',
          origem_id text NOT NULL DEFAULT '',
          reprogramada_de text NOT NULL DEFAULT '',
          reprogramacoes integer NOT NULL DEFAULT 0,
          criado_em timestamptz NOT NULL,
          atualizado_em timestamptz NOT NULL
        )
      `
        // Colunas novas logo depois do CREATE TABLE: num banco que já existe, o
        // CREATE não faz nada, e o ALTER é o que traz a coluna.
        .then(() => this.pool.sql`ALTER TABLE expediente_metas ADD COLUMN IF NOT EXISTS motivo text NOT NULL DEFAULT ''`)
        .then(() => this.pool.sql`ALTER TABLE expediente_metas ADD COLUMN IF NOT EXISTS dia_fim text NOT NULL DEFAULT ''`)
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_metas_usuario_dia_idx ON expediente_metas (usuario_email, dia)`)
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_metas_dia_idx ON expediente_metas (dia)`)
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_metas_origem_idx ON expediente_metas (origem_id) WHERE origem_id <> ''`)
        .then(
          () => this.pool.sql`
          CREATE TABLE IF NOT EXISTS expediente_dias (
            usuario_email text NOT NULL,
            dia text NOT NULL,
            encerrado_em timestamptz,
            encerramentos integer NOT NULL DEFAULT 0,
            justificativa_horario text NOT NULL DEFAULT '',
            minutos_apontados integer NOT NULL DEFAULT 0,
            minutos_jornada integer NOT NULL DEFAULT 0,
            atualizado_em timestamptz NOT NULL,
            PRIMARY KEY (usuario_email, dia)
          )
        `,
        )
        .then(
          () => this.pool.sql`
          CREATE TABLE IF NOT EXISTS expediente_semanas (
            usuario_email text NOT NULL,
            semana text NOT NULL,
            enviado_em timestamptz NOT NULL,
            envios integer NOT NULL DEFAULT 1,
            metas integer NOT NULL DEFAULT 0,
            atualizado_em timestamptz NOT NULL,
            PRIMARY KEY (usuario_email, semana)
          )
        `,
        )
        .then(() => this.pool.sql`ALTER TABLE expediente_semanas ADD COLUMN IF NOT EXISTS itens jsonb NOT NULL DEFAULT '[]'::jsonb`)
        .then(() => this.pool.sql`ALTER TABLE expediente_semanas ADD COLUMN IF NOT EXISTS referencia_em timestamptz`)
        .then(
          // Só de inclusão: nenhuma rota faz UPDATE ou DELETE aqui.
          () => this.pool.sql`
          CREATE TABLE IF NOT EXISTS expediente_alteracoes (
            id uuid PRIMARY KEY,
            usuario_email text NOT NULL,
            meta_id text NOT NULL,
            tipo text NOT NULL,
            dia_de text NOT NULL,
            dia_para text NOT NULL DEFAULT '',
            descricao text NOT NULL DEFAULT '',
            motivo text NOT NULL DEFAULT '',
            detalhe text NOT NULL DEFAULT '',
            no_plano boolean NOT NULL DEFAULT false,
            criado_em timestamptz NOT NULL
          )
        `,
        )
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_alteracoes_de_idx ON expediente_alteracoes (usuario_email, dia_de)`)
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_alteracoes_para_idx ON expediente_alteracoes (usuario_email, dia_para)`)
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_alteracoes_meta_idx ON expediente_alteracoes (meta_id)`)
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_alteracoes_criado_idx ON expediente_alteracoes (usuario_email, criado_em)`)
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada pra sempre.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }

  async listMetas(filtro: FiltroPeriodo): Promise<Meta[]> {
    await this.ensureSchema();
    if (filtro.emAndamento) {
      // A meta de vários dias que começou antes do período e ainda está nele.
      // Texto yyyy-mm-dd: a comparação de strings ordena igual à de datas.
      const { rows } = filtro.usuarioEmail
        ? await this.pool.sql<MetaRow>`
            SELECT * FROM expediente_metas
            WHERE usuario_email = ${filtro.usuarioEmail} AND dia < ${filtro.ate}
              AND (CASE WHEN dia_fim > dia THEN dia_fim ELSE dia END) >= ${filtro.desde}
            ORDER BY dia, ordem, criado_em
          `
        : await this.pool.sql<MetaRow>`
            SELECT * FROM expediente_metas
            WHERE dia < ${filtro.ate} AND (CASE WHEN dia_fim > dia THEN dia_fim ELSE dia END) >= ${filtro.desde}
            ORDER BY dia, ordem, criado_em
          `;
      return rows.map(metaDeRow);
    }
    const { rows } = filtro.usuarioEmail
      ? await this.pool.sql<MetaRow>`
          SELECT * FROM expediente_metas
          WHERE usuario_email = ${filtro.usuarioEmail} AND dia >= ${filtro.desde} AND dia < ${filtro.ate}
          ORDER BY dia, ordem, criado_em
        `
      : await this.pool.sql<MetaRow>`
          SELECT * FROM expediente_metas
          WHERE dia >= ${filtro.desde} AND dia < ${filtro.ate}
          ORDER BY dia, ordem, criado_em
        `;
    return rows.map(metaDeRow);
  }

  async getMeta(id: string): Promise<Meta | null> {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<MetaRow>`SELECT * FROM expediente_metas WHERE id = ${id}`;
    return rows[0] ? metaDeRow(rows[0]) : null;
  }

  async listCopias(origemIds: string[]): Promise<Meta[]> {
    if (origemIds.length === 0) return [];
    await this.ensureSchema();
    const { rows } = await this.pool.query<MetaRow>(`SELECT * FROM expediente_metas WHERE origem_id = ANY($1)`, [origemIds]);
    return rows.map(metaDeRow);
  }

  async listMetasDaTarefa(tarefaId: string): Promise<Meta[]> {
    // "" é o "sem tarefa" de quase todas as metas: não é uma tarefa a consultar.
    if (!tarefaId) return [];
    await this.ensureSchema();
    const { rows } = await this.pool.sql<MetaRow>`SELECT * FROM expediente_metas WHERE tarefa_id = ${tarefaId}`;
    return rows.map(metaDeRow);
  }

  async createMeta(data: NovaMeta): Promise<Meta> {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.pool.sql`
      INSERT INTO expediente_metas
        (id, usuario_email, dia, dia_fim, ordem, descricao, tarefa_id, status, observacao, motivo, plano_acao, encaminhamento,
         reprogramada_para, origem_id, reprogramada_de, reprogramacoes, criado_em, atualizado_em)
      VALUES
        (${id}, ${data.usuarioEmail}, ${data.dia}, ${data.diaFim ?? ""}, ${data.ordem}, ${data.descricao}, ${data.tarefaId}, ${data.status},
         ${data.observacao}, ${data.motivo}, ${data.planoAcao}, ${data.encaminhamento}, ${data.reprogramadaPara}, ${data.origemId},
         ${data.reprogramadaDe}, ${data.reprogramacoes}, ${now}, ${now})
    `;
    return { ...data, diaFim: data.diaFim ?? "", id, criadoEm: now, atualizadoEm: now };
  }

  /** Campo ausente no patch = não altera. "" é valor válido (limpa o texto ou a data). */
  async updateMeta(id: string, patch: PatchMeta): Promise<Meta | null> {
    await this.ensureSchema();
    const atualizadoEm = new Date().toISOString();
    const { rows } = await this.pool.sql<MetaRow>`
      UPDATE expediente_metas SET
        dia = COALESCE(${patch.dia ?? null}::text, dia),
        dia_fim = COALESCE(${patch.diaFim ?? null}::text, dia_fim),
        ordem = COALESCE(${patch.ordem ?? null}::integer, ordem),
        descricao = COALESCE(${patch.descricao ?? null}::text, descricao),
        tarefa_id = COALESCE(${patch.tarefaId ?? null}::text, tarefa_id),
        status = COALESCE(${patch.status ?? null}::text, status),
        motivo = COALESCE(${patch.motivo ?? null}::text, motivo),
        observacao = COALESCE(${patch.observacao ?? null}::text, observacao),
        plano_acao = COALESCE(${patch.planoAcao ?? null}::text, plano_acao),
        encaminhamento = COALESCE(${patch.encaminhamento ?? null}::text, encaminhamento),
        reprogramada_para = COALESCE(${patch.reprogramadaPara ?? null}::text, reprogramada_para),
        atualizado_em = ${atualizadoEm}
      WHERE id = ${id}
      RETURNING *
    `;
    return rows[0] ? metaDeRow(rows[0]) : null;
  }

  /**
   * Um único comando: o UPDATE da meta numa CTE e o INSERT do registro a partir
   * dela. `pool.sql` não abre transação (cada chamada pode cair numa conexão
   * diferente), e o comando único é atômico sozinho — se o INSERT falhar, a meta
   * não muda. Sem a meta, a CTE fica vazia e nada é inserido.
   *
   * Os parâmetros do SELECT levam cast explícito: no `INSERT ... SELECT` o
   * Postgres não os tipa pela coluna de destino, e um uuid chegaria como text.
   */
  async aplicarAlteracao(
    metaId: string,
    patch: PatchMeta,
    registro: NovaAlteracao,
  ): Promise<{ meta: Meta; alteracao: AlteracaoPlano } | null> {
    await this.ensureSchema();
    const agora = new Date().toISOString();
    const alteracaoId = crypto.randomUUID();
    const { rows } = await this.pool.sql<MetaRow>`
      WITH m AS (
        UPDATE expediente_metas SET
          dia = COALESCE(${patch.dia ?? null}::text, dia),
          dia_fim = COALESCE(${patch.diaFim ?? null}::text, dia_fim),
          ordem = COALESCE(${patch.ordem ?? null}::integer, ordem),
          descricao = COALESCE(${patch.descricao ?? null}::text, descricao),
          tarefa_id = COALESCE(${patch.tarefaId ?? null}::text, tarefa_id),
          status = COALESCE(${patch.status ?? null}::text, status),
          motivo = COALESCE(${patch.motivo ?? null}::text, motivo),
          observacao = COALESCE(${patch.observacao ?? null}::text, observacao),
          plano_acao = COALESCE(${patch.planoAcao ?? null}::text, plano_acao),
          encaminhamento = COALESCE(${patch.encaminhamento ?? null}::text, encaminhamento),
          reprogramada_para = COALESCE(${patch.reprogramadaPara ?? null}::text, reprogramada_para),
          atualizado_em = ${agora}
        WHERE id = ${metaId}
        RETURNING *
      ),
      a AS (
        INSERT INTO expediente_alteracoes
          (id, usuario_email, meta_id, tipo, dia_de, dia_para, descricao, motivo, detalhe, no_plano, criado_em)
        SELECT
          ${alteracaoId}::uuid, ${registro.usuarioEmail}::text, m.id::text, ${registro.tipo}::text, ${registro.diaDe}::text,
          ${registro.diaPara}::text, ${registro.descricao}::text, ${registro.motivo}::text, ${registro.detalhe}::text,
          ${registro.noPlano}::boolean, ${agora}::timestamptz
        FROM m
        RETURNING id
      )
      SELECT m.* FROM m, a
    `;
    if (!rows[0]) return null;
    return { meta: metaDeRow(rows[0]), alteracao: { ...registro, id: alteracaoId, criadoEm: agora } };
  }

  async listAlteracoes(filtro: FiltroPeriodo): Promise<AlteracaoPlano[]> {
    await this.ensureSchema();
    const { rows } = filtro.usuarioEmail
      ? await this.pool.sql<AlteracaoRow>`
          SELECT * FROM expediente_alteracoes
          WHERE usuario_email = ${filtro.usuarioEmail}
            AND ((dia_de >= ${filtro.desde} AND dia_de < ${filtro.ate}) OR (dia_para >= ${filtro.desde} AND dia_para < ${filtro.ate}))
          ORDER BY criado_em
        `
      : await this.pool.sql<AlteracaoRow>`
          SELECT * FROM expediente_alteracoes
          WHERE (dia_de >= ${filtro.desde} AND dia_de < ${filtro.ate}) OR (dia_para >= ${filtro.desde} AND dia_para < ${filtro.ate})
          ORDER BY criado_em
        `;
    return rows.map(alteracaoDeRow);
  }

  async listAlteracoesDasMetas(metaIds: string[]): Promise<AlteracaoPlano[]> {
    if (metaIds.length === 0) return [];
    await this.ensureSchema();
    const { rows } = await this.pool.query<AlteracaoRow>(
      `SELECT * FROM expediente_alteracoes WHERE meta_id = ANY($1) ORDER BY criado_em`,
      [metaIds],
    );
    return rows.map(alteracaoDeRow);
  }

  async listAlteracoesCriadasEntre(usuarioEmail: string, desdeIso: string, ateIso: string): Promise<AlteracaoPlano[]> {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<AlteracaoRow>`
      SELECT * FROM expediente_alteracoes
      WHERE usuario_email = ${usuarioEmail} AND criado_em >= ${desdeIso}::timestamptz AND criado_em < ${ateIso}::timestamptz
      ORDER BY criado_em
    `;
    return rows.map(alteracaoDeRow);
  }

  async removeMeta(id: string): Promise<boolean> {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM expediente_metas WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }

  async listDias(filtro: FiltroPeriodo): Promise<DiaExpediente[]> {
    await this.ensureSchema();
    const { rows } = filtro.usuarioEmail
      ? await this.pool.sql<DiaRow>`
          SELECT * FROM expediente_dias
          WHERE usuario_email = ${filtro.usuarioEmail} AND dia >= ${filtro.desde} AND dia < ${filtro.ate}
          ORDER BY dia
        `
      : await this.pool.sql<DiaRow>`
          SELECT * FROM expediente_dias WHERE dia >= ${filtro.desde} AND dia < ${filtro.ate} ORDER BY dia
        `;
    return rows.map(diaDeRow);
  }

  async getDia(usuarioEmail: string, dia: Ymd): Promise<DiaExpediente | null> {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<DiaRow>`
      SELECT * FROM expediente_dias WHERE usuario_email = ${usuarioEmail} AND dia = ${dia}
    `;
    return rows[0] ? diaDeRow(rows[0]) : null;
  }

  async salvarDia(data: Omit<DiaExpediente, "atualizadoEm">): Promise<DiaExpediente> {
    await this.ensureSchema();
    const atualizadoEm = new Date().toISOString();
    // NULLIF antes do cast: `''::timestamptz` derruba a query inteira, e ""
    // é justamente o valor do dia reaberto.
    await this.pool.sql`
      INSERT INTO expediente_dias
        (usuario_email, dia, encerrado_em, encerramentos, justificativa_horario, minutos_apontados, minutos_jornada, atualizado_em)
      VALUES
        (${data.usuarioEmail}, ${data.dia}, NULLIF(${data.encerradoEm}::text, '')::timestamptz, ${data.encerramentos},
         ${data.justificativaHorario}, ${data.minutosApontados}, ${data.minutosJornada}, ${atualizadoEm})
      ON CONFLICT (usuario_email, dia) DO UPDATE SET
        encerrado_em = EXCLUDED.encerrado_em,
        encerramentos = EXCLUDED.encerramentos,
        justificativa_horario = EXCLUDED.justificativa_horario,
        minutos_apontados = EXCLUDED.minutos_apontados,
        minutos_jornada = EXCLUDED.minutos_jornada,
        atualizado_em = EXCLUDED.atualizado_em
    `;
    return { ...data, atualizadoEm };
  }

  async listSemanas(filtro: FiltroPeriodo): Promise<PlanoSemana[]> {
    await this.ensureSchema();
    const { rows } = filtro.usuarioEmail
      ? await this.pool.sql<SemanaRow>`
          SELECT * FROM expediente_semanas
          WHERE usuario_email = ${filtro.usuarioEmail} AND semana >= ${filtro.desde} AND semana < ${filtro.ate}
        `
      : await this.pool.sql<SemanaRow>`
          SELECT * FROM expediente_semanas WHERE semana >= ${filtro.desde} AND semana < ${filtro.ate}
        `;
    return rows.map(semanaDeRow);
  }

  async getSemana(usuarioEmail: string, semana: Ymd): Promise<PlanoSemana | null> {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<SemanaRow>`
      SELECT * FROM expediente_semanas WHERE usuario_email = ${usuarioEmail} AND semana = ${semana}
    `;
    return rows[0] ? semanaDeRow(rows[0]) : null;
  }

  async salvarSemana(data: Omit<PlanoSemana, "atualizadoEm">): Promise<PlanoSemana> {
    await this.ensureSchema();
    const atualizadoEm = new Date().toISOString();
    // NULLIF antes do cast, como no encerramento do dia: "" é a semana sem
    // referência, e `''::timestamptz` derrubaria a gravação.
    await this.pool.sql`
      INSERT INTO expediente_semanas (usuario_email, semana, enviado_em, envios, metas, itens, referencia_em, atualizado_em)
      VALUES (${data.usuarioEmail}, ${data.semana}, ${data.enviadoEm}, ${data.envios}, ${data.metas},
              ${JSON.stringify(data.itens)}::jsonb, NULLIF(${data.referenciaEm}::text, '')::timestamptz, ${atualizadoEm})
      ON CONFLICT (usuario_email, semana) DO UPDATE SET
        enviado_em = EXCLUDED.enviado_em,
        envios = EXCLUDED.envios,
        metas = EXCLUDED.metas,
        itens = EXCLUDED.itens,
        referencia_em = EXCLUDED.referencia_em,
        atualizado_em = EXCLUDED.atualizado_em
    `;
    return { ...data, atualizadoEm };
  }

  async participantes(desde: Ymd): Promise<string[]> {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<{ usuario_email: string }>`
      SELECT DISTINCT usuario_email FROM expediente_metas WHERE dia >= ${desde} ORDER BY usuario_email
    `;
    return rows.map((r) => r.usuario_email);
  }
}
