import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import { CAMPOS_DA_FICHA, type DadosDaFicha, type Engenheiro } from "./engenheiros";

/**
 * Camada de dados das fichas dos engenheiros. Mesmo padrão das demais:
 * Postgres em produção, arquivo JSON local em desenvolvimento. No banco, os
 * campos da ficha ficam num jsonb só: um campo novo entra sem migração.
 */

export interface EngenheirosStore {
  /** Em ordem alfabética do nome. */
  list(): Promise<Engenheiro[]>;
  get(id: string): Promise<Engenheiro | null>;
  create(dados: DadosDaFicha, por: string): Promise<Engenheiro>;
  update(id: string, dados: DadosDaFicha, por: string): Promise<Engenheiro | null>;
  remove(id: string): Promise<boolean>;
}

const porNome = (a: Engenheiro, b: Engenheiro) => a.nome.localeCompare(b.nome, "pt-BR");

/** Só os campos da ficha, todos texto: um jsonb editado à mão não pode derrubar a tela. */
function fichaDe(v: unknown): DadosDaFicha {
  const o = typeof v === "object" && v !== null ? (v as Record<string, unknown>) : {};
  return Object.fromEntries(CAMPOS_DA_FICHA.map((c) => [c, typeof o[c] === "string" ? o[c] : ""])) as DadosDaFicha;
}

// ------------------------------------------------------------- JSON (dev)

class JsonEngenheirosStore implements EngenheirosStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Engenheiro[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Engenheiro[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(items: Engenheiro[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (items: Engenheiro[]) => { items: Engenheiro[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { items, result } = fn(this.readAll());
      this.writeAll(items);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async list() {
    return this.readAll().sort(porNome);
  }
  async get(id: string) {
    return this.readAll().find((e) => e.id === id) ?? null;
  }
  async create(dados: DadosDaFicha, por: string) {
    const now = new Date().toISOString();
    const e: Engenheiro = { ...fichaDe(dados), id: crypto.randomUUID(), criadoEm: now, atualizadoEm: now, atualizadoPor: por };
    return this.mutate((items) => ({ items: [...items, e], result: e }));
  }
  async update(id: string, dados: DadosDaFicha, por: string) {
    return this.mutate((items) => {
      const i = items.findIndex((e) => e.id === id);
      if (i < 0) return { items, result: null };
      const novo: Engenheiro = { ...items[i], ...fichaDe(dados), atualizadoEm: new Date().toISOString(), atualizadoPor: por };
      const next = [...items];
      next[i] = novo;
      return { items: next, result: novo };
    });
  }
  async remove(id: string) {
    return this.mutate((items) => {
      const next = items.filter((e) => e.id !== id);
      return { items: next, result: next.length !== items.length };
    });
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  id: string;
  /** jsonb: o driver já devolve o objeto. */
  dados: unknown;
  criado_em: string;
  atualizado_em: string;
  atualizado_por: string;
}

const rowTo = (r: Row): Engenheiro => ({
  ...fichaDe(r.dados),
  id: r.id,
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
  atualizadoPor: r.atualizado_por ?? "",
});

class PostgresEngenheirosStore implements EngenheirosStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS engenheiros_fichas (
          id uuid PRIMARY KEY,
          dados jsonb NOT NULL DEFAULT '{}'::jsonb,
          criado_em timestamptz NOT NULL,
          atualizado_em timestamptz NOT NULL,
          atualizado_por text NOT NULL DEFAULT ''
        )
      `
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada para sempre.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }

  async list() {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM engenheiros_fichas`;
    return rows.map(rowTo).sort(porNome);
  }
  async get(id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM engenheiros_fichas WHERE id = ${id}`;
    return rows[0] ? rowTo(rows[0]) : null;
  }
  async create(dados: DadosDaFicha, por: string) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const ficha = fichaDe(dados);
    await this.pool.sql`
      INSERT INTO engenheiros_fichas (id, dados, criado_em, atualizado_em, atualizado_por)
      VALUES (${id}, ${JSON.stringify(ficha)}::jsonb, ${now}, ${now}, ${por})
    `;
    return { ...ficha, id, criadoEm: now, atualizadoEm: now, atualizadoPor: por };
  }
  async update(id: string, dados: DadosDaFicha, por: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`
      UPDATE engenheiros_fichas SET
        dados = ${JSON.stringify(fichaDe(dados))}::jsonb,
        atualizado_em = ${new Date().toISOString()},
        atualizado_por = ${por}
      WHERE id = ${id}
      RETURNING *
    `;
    return rows[0] ? rowTo(rows[0]) : null;
  }
  async remove(id: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM engenheiros_fichas WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaEngenheirosStore?: EngenheirosStore };

export function getEngenheirosStore(): EngenheirosStore {
  if (!g.__gtaEngenheirosStore) {
    g.__gtaEngenheirosStore = getDbUrl()
      ? new PostgresEngenheirosStore()
      : new JsonEngenheirosStore(path.join(process.cwd(), "data", "engenheiros-fichas.json"));
  }
  return g.__gtaEngenheirosStore;
}
