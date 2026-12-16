import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import type { AnexoTarefa } from "./anexos";
import { getDbUrl } from "./postgres-store";

/**
 * Onde ficam os anexos das tarefas.
 *
 * - O ARQUIVO vai para o Vercel Blob em produção (com BLOB_READ_WRITE_TOKEN),
 *   em `tarefas/<tarefaId>/…`, com sufixo aleatório; no desenvolvimento, para
 *   `data/uploads/tarefas/`. O endereço nunca sai do servidor: o download passa
 *   pela rota autenticada, como nos anexos das aprovações.
 * - O REGISTRO (nome, tamanho, quem enviou) vai para a tabela `tarefa_anexos`,
 *   ou `data/tarefas-anexos.json` no desenvolvimento. Fica fora da tarefa para
 *   que um envio nunca dispute a gravação com a edição da tarefa.
 */

export type AnexoGuardado = AnexoTarefa & { url: string; blob: boolean };

/** Só o que a tela pode ver: sem o endereço do arquivo. */
export function anexoPublico(a: AnexoGuardado): AnexoTarefa {
  const { url: _url, blob: _blob, ...resto } = a;
  void _url;
  void _blob;
  return resto;
}

export interface AnexosTarefaStore {
  list(tarefaId: string): Promise<AnexoGuardado[]>;
  /** tarefaId → quantos anexos tem (só as que têm algum). */
  contagens(): Promise<Record<string, number>>;
  get(id: string): Promise<AnexoGuardado | null>;
  add(anexo: AnexoGuardado): Promise<void>;
  remove(id: string): Promise<boolean>;
  /** Tira os registros da tarefa e os devolve, para os arquivos serem apagados. */
  removeDaTarefa(tarefaId: string): Promise<AnexoGuardado[]>;
}

const maisAntigoPrimeiro = (a: AnexoGuardado, b: AnexoGuardado) => (a.enviadoEm < b.enviadoEm ? -1 : a.enviadoEm > b.enviadoEm ? 1 : 0);

// ---------------------------------------------------------------- JSON (dev)

class JsonAnexosStore implements AnexosTarefaStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private ler(): AnexoGuardado[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as AnexoGuardado[]) : [];
    } catch {
      return [];
    }
  }
  private mudar<T>(fn: (todos: AnexoGuardado[]) => { todos: AnexoGuardado[]; resultado: T }): Promise<T> {
    const run = this.queue.then(() => {
      const antes = this.ler();
      const { todos, resultado } = fn(antes);
      // Nada mudou: não regrava o arquivo.
      if (todos === antes) return resultado;
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(todos, null, 2), "utf8");
      fs.renameSync(tmp, this.file);
      return resultado;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }
  async list(tarefaId: string) {
    return this.ler().filter((a) => a.tarefaId === tarefaId).sort(maisAntigoPrimeiro);
  }
  async contagens() {
    const r: Record<string, number> = {};
    for (const a of this.ler()) r[a.tarefaId] = (r[a.tarefaId] ?? 0) + 1;
    return r;
  }
  async get(id: string) {
    return this.ler().find((a) => a.id === id) ?? null;
  }
  async add(anexo: AnexoGuardado) {
    await this.mudar((todos) => ({ todos: [...todos, anexo], resultado: undefined }));
  }
  async remove(id: string) {
    return this.mudar((todos) => {
      const resto = todos.filter((a) => a.id !== id);
      return resto.length === todos.length ? { todos, resultado: false } : { todos: resto, resultado: true };
    });
  }
  async removeDaTarefa(tarefaId: string) {
    return this.mudar((todos) => {
      const daTarefa = todos.filter((a) => a.tarefaId === tarefaId);
      return daTarefa.length ? { todos: todos.filter((a) => a.tarefaId !== tarefaId), resultado: daTarefa } : { todos, resultado: [] };
    });
  }
}

// ------------------------------------------------------------ Postgres (prod)

interface Row {
  id: string;
  tarefa_id: string;
  nome: string;
  tamanho: number;
  url: string;
  blob: boolean;
  enviado_por: string;
  enviado_por_nome: string;
  enviado_em: string;
}
const daLinha = (r: Row): AnexoGuardado => ({
  id: r.id,
  tarefaId: r.tarefa_id,
  nome: r.nome,
  tamanho: Number(r.tamanho),
  url: r.url,
  blob: r.blob,
  enviadoPor: r.enviado_por,
  enviadoPorNome: r.enviado_por_nome,
  enviadoEm: new Date(r.enviado_em).toISOString(),
});

class PostgresAnexosStore implements AnexosTarefaStore {
  private pool: VercelPool;
  private pronto: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private esquema(): Promise<void> {
    if (!this.pronto) {
      this.pronto = this.pool.sql`
        CREATE TABLE IF NOT EXISTS tarefa_anexos (
          id uuid PRIMARY KEY,
          tarefa_id uuid NOT NULL,
          nome text NOT NULL,
          tamanho integer NOT NULL,
          url text NOT NULL,
          blob boolean NOT NULL,
          enviado_por text NOT NULL,
          enviado_por_nome text NOT NULL DEFAULT '',
          enviado_em timestamptz NOT NULL
        )
      `
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS tarefa_anexos_tarefa ON tarefa_anexos (tarefa_id)`)
        .then(() => undefined);
    }
    return this.pronto;
  }
  async list(tarefaId: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM tarefa_anexos WHERE tarefa_id = ${tarefaId} ORDER BY enviado_em ASC`;
    return rows.map(daLinha);
  }
  async contagens() {
    await this.esquema();
    const { rows } = await this.pool.sql<{ tarefa_id: string; n: number }>`
      SELECT tarefa_id, COUNT(*)::int AS n FROM tarefa_anexos GROUP BY tarefa_id
    `;
    return Object.fromEntries(rows.map((r) => [r.tarefa_id, Number(r.n)]));
  }
  async get(id: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM tarefa_anexos WHERE id = ${id}`;
    return rows[0] ? daLinha(rows[0]) : null;
  }
  async add(a: AnexoGuardado) {
    await this.esquema();
    await this.pool.sql`
      INSERT INTO tarefa_anexos (id, tarefa_id, nome, tamanho, url, blob, enviado_por, enviado_por_nome, enviado_em)
      VALUES (${a.id}, ${a.tarefaId}, ${a.nome}, ${a.tamanho}, ${a.url}, ${a.blob}, ${a.enviadoPor}, ${a.enviadoPorNome}, ${a.enviadoEm})
    `;
  }
  async remove(id: string) {
    await this.esquema();
    const { rowCount } = await this.pool.sql`DELETE FROM tarefa_anexos WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
  async removeDaTarefa(tarefaId: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<Row>`DELETE FROM tarefa_anexos WHERE tarefa_id = ${tarefaId} RETURNING *`;
    return rows.map(daLinha);
  }
}

const g = globalThis as unknown as { __gtaAnexosTarefa?: AnexosTarefaStore };

export function getAnexosTarefaStore(): AnexosTarefaStore {
  if (!g.__gtaAnexosTarefa) {
    g.__gtaAnexosTarefa = getDbUrl()
      ? new PostgresAnexosStore()
      : new JsonAnexosStore(path.join(process.cwd(), "data", "tarefas-anexos.json"));
  }
  return g.__gtaAnexosTarefa;
}

// ------------------------------------------------------------------ os arquivos

const usaBlob = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);
const pastaLocal = () => path.join(process.cwd(), "data", "uploads");

/** Só letras, números, ponto e hífen no caminho guardado (o nome de verdade fica no registro). */
const nomeNoCaminho = (nome: string) =>
  nome.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.-]+/g, "_").slice(-80) || "arquivo";

/** Grava o arquivo e devolve onde ficou. */
export async function salvarArquivo(
  tarefaId: string,
  anexoId: string,
  nome: string,
  contentType: string,
  bytes: Buffer,
): Promise<{ url: string; blob: boolean }> {
  const chave = `tarefas/${tarefaId}/${anexoId}-${nomeNoCaminho(nome)}`;
  if (usaBlob()) {
    const { put } = await import("@vercel/blob");
    const res = await put(chave, bytes, { access: "public", addRandomSuffix: true, contentType });
    return { url: res.url, blob: true };
  }
  const destino = path.join(pastaLocal(), chave);
  fs.mkdirSync(path.dirname(destino), { recursive: true });
  fs.writeFileSync(destino, bytes);
  return { url: chave, blob: false };
}

export async function lerArquivo(a: Pick<AnexoGuardado, "url" | "blob">): Promise<Buffer> {
  if (a.blob) {
    const res = await fetch(a.url);
    if (!res.ok) throw new Error(`Falha ao ler o anexo (HTTP ${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  return fs.promises.readFile(path.join(pastaLocal(), a.url));
}

/** `false` = não deu para apagar agora (quem chamou decide se mantém o registro para tentar de novo). */
export async function apagarArquivo(a: Pick<AnexoGuardado, "url" | "blob">): Promise<boolean> {
  try {
    if (a.blob) {
      const { del } = await import("@vercel/blob");
      await del(a.url);
    } else {
      fs.rmSync(path.join(pastaLocal(), a.url), { force: true });
    }
    return true;
  } catch (e) {
    console.error("Anexo de tarefa: o arquivo não foi apagado —", e);
    return false;
  }
}
