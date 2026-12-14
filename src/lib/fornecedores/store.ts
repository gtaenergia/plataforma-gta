import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import type { ContatoFornecedor, Fornecedor } from "./types";

/**
 * Camada de dados dos Fornecedores. Mesmo padrão das demais: Postgres em
 * produção, arquivo JSON local em desenvolvimento. Categorias e contatos são
 * listas dentro do próprio fornecedor (jsonb).
 */

type CreateInput = Omit<Fornecedor, "id" | "criadoEm" | "atualizadoEm">;
type UpdatePatch = Partial<Omit<Fornecedor, "id" | "criadoEm" | "criadoPor" | "criadoPorNome" | "atualizadoEm">>;

export interface FornecedorStore {
  /** Em ordem alfabética. */
  list(): Promise<Fornecedor[]>;
  get(id: string): Promise<Fornecedor | null>;
  create(data: CreateInput): Promise<Fornecedor>;
  update(id: string, patch: UpdatePatch): Promise<Fornecedor | null>;
  remove(id: string): Promise<boolean>;
}

// ------------------------------------------------------------- JSON (dev)

class JsonFornecedorStore implements FornecedorStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Fornecedor[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Fornecedor[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(items: Fornecedor[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (items: Fornecedor[]) => { items: Fornecedor[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { items, result } = fn(this.readAll());
      this.writeAll(items);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async list() {
    return this.readAll().sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }
  async get(id: string) {
    return this.readAll().find((f) => f.id === id) ?? null;
  }
  async create(data: CreateInput) {
    const now = new Date().toISOString();
    const f: Fornecedor = { ...data, id: crypto.randomUUID(), criadoEm: now, atualizadoEm: now };
    return this.mutate((items) => ({ items: [...items, f], result: f }));
  }
  async update(id: string, patch: UpdatePatch) {
    return this.mutate((items) => {
      const i = items.findIndex((f) => f.id === id);
      if (i < 0) return { items, result: null };
      const updated: Fornecedor = { ...items[i], ...patch, id, atualizadoEm: new Date().toISOString() };
      const next = [...items];
      next[i] = updated;
      return { items: next, result: updated };
    });
  }
  async remove(id: string) {
    return this.mutate((items) => {
      const next = items.filter((f) => f.id !== id);
      return { items: next, result: next.length !== items.length };
    });
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  id: string;
  nome: string;
  razao_social: string;
  documento: string;
  cidade: string;
  uf: string;
  site: string;
  /** jsonb: o driver já devolve as listas. */
  categorias: unknown;
  contatos: unknown;
  condicoes: string;
  cotacao: string;
  observacoes: string;
  criado_por: string;
  criado_por_nome: string | null;
  criado_em: string;
  atualizado_em: string;
}

const texto = (v: unknown) => (typeof v === "string" ? v : "");

/** Só o que tem forma de lista: um jsonb editado à mão não pode derrubar a tela. */
function categoriasDe(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}
function contatosDe(v: unknown): ContatoFornecedor[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
    .map((x) => ({ nome: texto(x.nome), funcao: texto(x.funcao), telefone: texto(x.telefone), email: texto(x.email) }));
}

const rowTo = (r: Row): Fornecedor => ({
  id: r.id,
  nome: r.nome,
  razaoSocial: r.razao_social ?? "",
  documento: r.documento ?? "",
  cidade: r.cidade ?? "",
  uf: r.uf ?? "",
  site: r.site ?? "",
  categorias: categoriasDe(r.categorias),
  contatos: contatosDe(r.contatos),
  condicoes: r.condicoes ?? "",
  cotacao: r.cotacao ?? "",
  observacoes: r.observacoes ?? "",
  criadoPor: r.criado_por,
  criadoPorNome: r.criado_por_nome ?? undefined,
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

class PostgresFornecedorStore implements FornecedorStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS fornecedores (
          id uuid PRIMARY KEY,
          nome text NOT NULL,
          razao_social text NOT NULL DEFAULT '',
          documento text NOT NULL DEFAULT '',
          cidade text NOT NULL DEFAULT '',
          uf text NOT NULL DEFAULT '',
          site text NOT NULL DEFAULT '',
          categorias jsonb NOT NULL DEFAULT '[]'::jsonb,
          contatos jsonb NOT NULL DEFAULT '[]'::jsonb,
          condicoes text NOT NULL DEFAULT '',
          cotacao text NOT NULL DEFAULT '',
          observacoes text NOT NULL DEFAULT '',
          criado_por text NOT NULL,
          criado_por_nome text,
          criado_em timestamptz NOT NULL,
          atualizado_em timestamptz NOT NULL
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
    const { rows } = await this.pool.sql<Row>`SELECT * FROM fornecedores ORDER BY nome ASC`;
    // O banco ordena pela colação dele; a tela espera a ordem do português.
    return rows.map(rowTo).sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  }
  async get(id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM fornecedores WHERE id = ${id}`;
    return rows[0] ? rowTo(rows[0]) : null;
  }
  async create(data: CreateInput) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.pool.sql`
      INSERT INTO fornecedores
        (id, nome, razao_social, documento, cidade, uf, site, categorias, contatos, condicoes, cotacao, observacoes,
         criado_por, criado_por_nome, criado_em, atualizado_em)
      VALUES
        (${id}, ${data.nome}, ${data.razaoSocial}, ${data.documento}, ${data.cidade}, ${data.uf}, ${data.site},
         ${JSON.stringify(data.categorias)}::jsonb, ${JSON.stringify(data.contatos)}::jsonb, ${data.condicoes},
         ${data.cotacao}, ${data.observacoes}, ${data.criadoPor}, ${data.criadoPorNome ?? null}, ${now}, ${now})
    `;
    return { ...data, id, criadoEm: now, atualizadoEm: now };
  }
  async update(id: string, patch: UpdatePatch) {
    await this.ensureSchema();
    const atualizadoEm = new Date().toISOString();
    const categorias = patch.categorias === undefined ? null : JSON.stringify(patch.categorias);
    const contatos = patch.contatos === undefined ? null : JSON.stringify(patch.contatos);
    const { rows } = await this.pool.sql<Row>`
      UPDATE fornecedores SET
        nome = COALESCE(${patch.nome ?? null}::text, nome),
        razao_social = COALESCE(${patch.razaoSocial ?? null}::text, razao_social),
        documento = COALESCE(${patch.documento ?? null}::text, documento),
        cidade = COALESCE(${patch.cidade ?? null}::text, cidade),
        uf = COALESCE(${patch.uf ?? null}::text, uf),
        site = COALESCE(${patch.site ?? null}::text, site),
        categorias = COALESCE(${categorias}::jsonb, categorias),
        contatos = COALESCE(${contatos}::jsonb, contatos),
        condicoes = COALESCE(${patch.condicoes ?? null}::text, condicoes),
        cotacao = COALESCE(${patch.cotacao ?? null}::text, cotacao),
        observacoes = COALESCE(${patch.observacoes ?? null}::text, observacoes),
        atualizado_em = ${atualizadoEm}
      WHERE id = ${id}
      RETURNING *
    `;
    return rows[0] ? rowTo(rows[0]) : null;
  }
  async remove(id: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM fornecedores WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaFornecedorStore?: FornecedorStore };

export function getFornecedorStore(): FornecedorStore {
  if (!g.__gtaFornecedorStore) {
    g.__gtaFornecedorStore = getDbUrl()
      ? new PostgresFornecedorStore()
      : new JsonFornecedorStore(path.join(process.cwd(), "data", "fornecedores.json"));
  }
  return g.__gtaFornecedorStore;
}
