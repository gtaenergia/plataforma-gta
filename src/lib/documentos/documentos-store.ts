import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import type { Documento } from "./arquivos";

/**
 * Camada de dados dos modelos e documentos internos (ver `arquivos.ts`). O mesmo
 * desenho dos manuais de Ajuda: Postgres em produção, arquivo JSON local em
 * desenvolvimento, e o arquivo junto do registro, em base64 (são poucos e
 * pequenos; assim não há armazenamento à parte para configurar). A lista nunca
 * carrega o conteúdo — ele só é lido quando alguém baixa.
 */

type Novo = Omit<Documento, "id" | "criadoEm" | "atualizadoEm" | "tamanho"> & { bytes: Buffer };
type Mudanca = { titulo?: string; descricao?: string; categoria?: string; arquivo?: { nomeArquivo: string; bytes: Buffer; enviadoPor: string; enviadoPorNome: string } };

export interface DocumentosStore {
  /** Em ordem alfabética do título, sem o conteúdo. */
  list(): Promise<Documento[]>;
  get(id: string): Promise<Documento | null>;
  /** O arquivo do documento; null se ele não existe. */
  conteudo(id: string): Promise<Buffer | null>;
  create(data: Novo): Promise<Documento>;
  update(id: string, mudanca: Mudanca): Promise<Documento | null>;
  remove(id: string): Promise<boolean>;
}

const porTitulo = (a: Documento, b: Documento) => a.titulo.localeCompare(b.titulo, "pt-BR");

// ------------------------------------------------------------- JSON (dev)

type Guardado = Documento & { conteudo: string };

function semConteudo(m: Guardado): Documento {
  const { conteudo: _conteudo, ...resto } = m;
  void _conteudo;
  // Registro gravado antes da categoria existir.
  return { ...resto, categoria: resto.categoria ?? "" };
}

class JsonDocumentosStore implements DocumentosStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Guardado[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Guardado[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(items: Guardado[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (items: Guardado[]) => { items: Guardado[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { items, result } = fn(this.readAll());
      this.writeAll(items);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async list() {
    return this.readAll().map(semConteudo).sort(porTitulo);
  }
  async get(id: string) {
    const m = this.readAll().find((x) => x.id === id);
    return m ? semConteudo(m) : null;
  }
  async conteudo(id: string) {
    const m = this.readAll().find((x) => x.id === id);
    return m ? Buffer.from(m.conteudo, "base64") : null;
  }
  async create(data: Novo) {
    const now = new Date().toISOString();
    const { bytes, ...resto } = data;
    const m: Guardado = { ...resto, tamanho: bytes.length, id: crypto.randomUUID(), criadoEm: now, atualizadoEm: now, conteudo: bytes.toString("base64") };
    return this.mutate((items) => ({ items: [...items, m], result: semConteudo(m) }));
  }
  async update(id: string, mudanca: Mudanca) {
    return this.mutate((items) => {
      const i = items.findIndex((x) => x.id === id);
      if (i < 0) return { items, result: null };
      const novo: Guardado = {
        ...items[i],
        ...(mudanca.titulo !== undefined ? { titulo: mudanca.titulo } : {}),
        ...(mudanca.descricao !== undefined ? { descricao: mudanca.descricao } : {}),
        ...(mudanca.categoria !== undefined ? { categoria: mudanca.categoria } : {}),
        ...(mudanca.arquivo
          ? {
              nomeArquivo: mudanca.arquivo.nomeArquivo,
              tamanho: mudanca.arquivo.bytes.length,
              conteudo: mudanca.arquivo.bytes.toString("base64"),
              enviadoPor: mudanca.arquivo.enviadoPor,
              enviadoPorNome: mudanca.arquivo.enviadoPorNome,
            }
          : {}),
        atualizadoEm: new Date().toISOString(),
      };
      const next = [...items];
      next[i] = novo;
      return { items: next, result: semConteudo(novo) };
    });
  }
  async remove(id: string) {
    return this.mutate((items) => {
      const next = items.filter((x) => x.id !== id);
      return { items: next, result: next.length !== items.length };
    });
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  id: string;
  titulo: string;
  descricao: string;
  categoria: string;
  nome_arquivo: string;
  tamanho: number | string;
  enviado_por: string;
  enviado_por_nome: string;
  criado_em: string;
  atualizado_em: string;
}

const rowTo = (r: Row): Documento => ({
  id: r.id,
  titulo: r.titulo,
  descricao: r.descricao ?? "",
  categoria: r.categoria ?? "",
  nomeArquivo: r.nome_arquivo,
  tamanho: Number(r.tamanho),
  enviadoPor: r.enviado_por,
  enviadoPorNome: r.enviado_por_nome ?? "",
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

class PostgresDocumentosStore implements DocumentosStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS documentos_internos (
          id uuid PRIMARY KEY,
          titulo text NOT NULL,
          descricao text NOT NULL DEFAULT '',
          categoria text NOT NULL DEFAULT '',
          nome_arquivo text NOT NULL,
          tamanho integer NOT NULL,
          conteudo text NOT NULL,
          enviado_por text NOT NULL,
          enviado_por_nome text NOT NULL DEFAULT '',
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
    // Sem a coluna `conteudo`: a lista não carrega os arquivos.
    const { rows } = await this.pool.sql<Row>`
      SELECT id, titulo, descricao, categoria, nome_arquivo, tamanho, enviado_por, enviado_por_nome, criado_em, atualizado_em
      FROM documentos_internos
    `;
    return rows.map(rowTo).sort(porTitulo);
  }
  async get(id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`
      SELECT id, titulo, descricao, categoria, nome_arquivo, tamanho, enviado_por, enviado_por_nome, criado_em, atualizado_em
      FROM documentos_internos WHERE id = ${id}
    `;
    return rows[0] ? rowTo(rows[0]) : null;
  }
  async conteudo(id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<{ conteudo: string }>`SELECT conteudo FROM documentos_internos WHERE id = ${id}`;
    return rows[0] ? Buffer.from(rows[0].conteudo, "base64") : null;
  }
  async create(data: Novo) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await this.pool.sql`
      INSERT INTO documentos_internos
        (id, titulo, descricao, categoria, nome_arquivo, tamanho, conteudo, enviado_por, enviado_por_nome, criado_em, atualizado_em)
      VALUES
        (${id}, ${data.titulo}, ${data.descricao}, ${data.categoria}, ${data.nomeArquivo}, ${data.bytes.length}, ${data.bytes.toString("base64")},
         ${data.enviadoPor}, ${data.enviadoPorNome}, ${now}, ${now})
    `;
    const { bytes, ...resto } = data;
    return { ...resto, tamanho: bytes.length, id, criadoEm: now, atualizadoEm: now };
  }
  async update(id: string, mudanca: Mudanca) {
    await this.ensureSchema();
    const now = new Date().toISOString();
    const a = mudanca.arquivo;
    const { rows } = await this.pool.sql<Row>`
      UPDATE documentos_internos SET
        titulo = COALESCE(${mudanca.titulo ?? null}::text, titulo),
        descricao = COALESCE(${mudanca.descricao ?? null}::text, descricao),
        categoria = COALESCE(${mudanca.categoria ?? null}::text, categoria),
        nome_arquivo = COALESCE(${a?.nomeArquivo ?? null}::text, nome_arquivo),
        tamanho = COALESCE(${a ? a.bytes.length : null}::integer, tamanho),
        conteudo = COALESCE(${a ? a.bytes.toString("base64") : null}::text, conteudo),
        enviado_por = COALESCE(${a?.enviadoPor ?? null}::text, enviado_por),
        enviado_por_nome = COALESCE(${a?.enviadoPorNome ?? null}::text, enviado_por_nome),
        atualizado_em = ${now}
      WHERE id = ${id}
      RETURNING id, titulo, descricao, categoria, nome_arquivo, tamanho, enviado_por, enviado_por_nome, criado_em, atualizado_em
    `;
    return rows[0] ? rowTo(rows[0]) : null;
  }
  async remove(id: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM documentos_internos WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaDocumentosStore?: DocumentosStore };

export function getDocumentosStore(): DocumentosStore {
  if (!g.__gtaDocumentosStore) {
    g.__gtaDocumentosStore = getDbUrl()
      ? new PostgresDocumentosStore()
      : new JsonDocumentosStore(path.join(process.cwd(), "data", "documentos-internos.json"));
  }
  return g.__gtaDocumentosStore;
}
