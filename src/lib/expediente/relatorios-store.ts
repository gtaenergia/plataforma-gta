import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import type { RelatorioSemana } from "./relatorio";
import type { EscopoRelatorio, RelatorioGerado, RelatorioGeradoCompleto } from "./relatorios-gerados";

/**
 * Camada de dados dos relatórios gerados (ver `relatorios-gerados.ts`). Mesmo
 * padrão das demais: Postgres em produção, arquivo JSON local em
 * desenvolvimento. A lista nunca traz o modelo — ele só desce no `get`.
 */

type Novo = Omit<RelatorioGeradoCompleto, "id" | "geradoEm">;

export interface RelatoriosStore {
  /** Do mais recente para o mais antigo, sem o modelo. */
  list(limite: number): Promise<RelatorioGerado[]>;
  get(id: string): Promise<RelatorioGeradoCompleto | null>;
  create(data: Novo): Promise<RelatorioGerado>;
  remove(id: string): Promise<boolean>;
}

function semModelo(r: RelatorioGeradoCompleto): RelatorioGerado {
  const { relatorio: _relatorio, ...resto } = r;
  void _relatorio;
  return resto;
}

// ------------------------------------------------------------- JSON (dev)

class JsonRelatoriosStore implements RelatoriosStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): RelatorioGeradoCompleto[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as RelatorioGeradoCompleto[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(items: RelatorioGeradoCompleto[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (items: RelatorioGeradoCompleto[]) => { items: RelatorioGeradoCompleto[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { items, result } = fn(this.readAll());
      this.writeAll(items);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async list(limite: number) {
    return this.readAll()
      .sort((a, b) => (a.geradoEm < b.geradoEm ? 1 : a.geradoEm > b.geradoEm ? -1 : 0))
      .slice(0, limite)
      .map(semModelo);
  }
  async get(id: string) {
    return this.readAll().find((r) => r.id === id) ?? null;
  }
  async create(data: Novo) {
    const r: RelatorioGeradoCompleto = { ...data, id: crypto.randomUUID(), geradoEm: new Date().toISOString() };
    return this.mutate((items) => ({ items: [...items, r], result: semModelo(r) }));
  }
  async remove(id: string) {
    return this.mutate((items) => {
      const next = items.filter((r) => r.id !== id);
      return { items: next, result: next.length !== items.length };
    });
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  id: string;
  semana: string;
  escopo: string;
  pessoa_email: string;
  titulo: string;
  alvo: string;
  situacao_em: string;
  arquivo: string;
  gerado_por: string;
  gerado_por_nome: string;
  gerado_em: string;
  /** jsonb: o driver já devolve o objeto. Só vem no `get`. */
  relatorio?: RelatorioSemana;
}

const rowTo = (r: Row): RelatorioGerado => ({
  id: r.id,
  semana: r.semana,
  escopo: (r.escopo === "equipe" ? "equipe" : "pessoa") as EscopoRelatorio,
  pessoaEmail: r.pessoa_email ?? "",
  titulo: r.titulo ?? "",
  alvo: r.alvo ?? "",
  situacaoEm: r.situacao_em ?? "",
  arquivo: r.arquivo ?? "",
  geradoPor: r.gerado_por,
  geradoPorNome: r.gerado_por_nome ?? "",
  geradoEm: new Date(r.gerado_em).toISOString(),
});

class PostgresRelatoriosStore implements RelatoriosStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS expediente_relatorios (
          id uuid PRIMARY KEY,
          semana text NOT NULL,
          escopo text NOT NULL,
          pessoa_email text NOT NULL DEFAULT '',
          titulo text NOT NULL DEFAULT '',
          alvo text NOT NULL DEFAULT '',
          situacao_em text NOT NULL DEFAULT '',
          arquivo text NOT NULL DEFAULT '',
          gerado_por text NOT NULL,
          gerado_por_nome text NOT NULL DEFAULT '',
          gerado_em timestamptz NOT NULL,
          relatorio jsonb NOT NULL
        )
      `
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS expediente_relatorios_gerado_idx ON expediente_relatorios (gerado_em DESC)`)
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada para sempre.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }

  async list(limite: number) {
    await this.ensureSchema();
    // Sem a coluna `relatorio`: a lista não carrega os modelos inteiros.
    const { rows } = await this.pool.sql<Row>`
      SELECT id, semana, escopo, pessoa_email, titulo, alvo, situacao_em, arquivo, gerado_por, gerado_por_nome, gerado_em
      FROM expediente_relatorios
      ORDER BY gerado_em DESC
      LIMIT ${limite}
    `;
    return rows.map(rowTo);
  }
  async get(id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM expediente_relatorios WHERE id = ${id}`;
    const r = rows[0];
    return r?.relatorio ? { ...rowTo(r), relatorio: r.relatorio } : null;
  }
  async create(data: Novo) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const geradoEm = new Date().toISOString();
    await this.pool.sql`
      INSERT INTO expediente_relatorios
        (id, semana, escopo, pessoa_email, titulo, alvo, situacao_em, arquivo, gerado_por, gerado_por_nome, gerado_em, relatorio)
      VALUES
        (${id}, ${data.semana}, ${data.escopo}, ${data.pessoaEmail}, ${data.titulo}, ${data.alvo}, ${data.situacaoEm},
         ${data.arquivo}, ${data.geradoPor}, ${data.geradoPorNome}, ${geradoEm}, ${JSON.stringify(data.relatorio)}::jsonb)
    `;
    const { relatorio: _relatorio, ...resto } = data;
    void _relatorio;
    return { ...resto, id, geradoEm };
  }
  async remove(id: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM expediente_relatorios WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaRelatoriosStore?: RelatoriosStore };

export function getRelatoriosStore(): RelatoriosStore {
  if (!g.__gtaRelatoriosStore) {
    g.__gtaRelatoriosStore = getDbUrl()
      ? new PostgresRelatoriosStore()
      : new JsonRelatoriosStore(path.join(process.cwd(), "data", "expediente-relatorios.json"));
  }
  return g.__gtaRelatoriosStore;
}
