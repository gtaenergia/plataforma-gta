import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import {
  MAX_ARQUIVOS_CONHECIMENTO,
  chaveDoTitulo,
  ordenarPorTitulo,
  resumoDoArquivo,
  type AlteracaoDoConhecimento,
  type ArquivoDeConhecimento,
  type ItemDoIndice,
  type NovoConhecimento,
  type ResumoDoConhecimento,
} from "./conhecimento";

/**
 * Onde a base de conhecimento da assistente fica guardada (ver
 * `conhecimento.ts`). Produção: tabela `assistente_conhecimento`.
 * Desenvolvimento: data/assistente-conhecimento.json.
 *
 * O título é único sem acento e sem caixa (coluna `chave`): é por ele que a
 * assistente pede o arquivo.
 */
export interface Autor {
  email: string;
  nome: string;
}

export type FalhaAoGravar = "titulo_repetido" | "limite";

export interface ConhecimentoStore {
  /** Todos os arquivos, ativos ou não, por título — sem o conteúdo. */
  listar(): Promise<ResumoDoConhecimento[]>;
  obter(id: string): Promise<ArquivoDeConhecimento | null>;
  /** Título e descrição dos arquivos ativos, por título: o que vai nas instruções da assistente. */
  indice(): Promise<ItemDoIndice[]>;
  /** Os arquivos ativos, inteiros: para a assistente abrir ou procurar. */
  ativos(): Promise<ArquivoDeConhecimento[]>;
  criar(dados: NovoConhecimento, autor: Autor): Promise<ArquivoDeConhecimento | FalhaAoGravar>;
  /** `null` quando o arquivo não existe. */
  alterar(id: string, mudanca: AlteracaoDoConhecimento, autor: Autor): Promise<ArquivoDeConhecimento | null | "titulo_repetido">;
  excluir(id: string): Promise<boolean>;
}

// ------------------------------------------------------------- JSON (dev)

export class JsonConhecimentoStore implements ConhecimentoStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): ArquivoDeConhecimento[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as ArquivoDeConhecimento[]) : [];
    } catch {
      return [];
    }
  }
  private mutate<T>(fn: (todos: ArquivoDeConhecimento[]) => { todos: ArquivoDeConhecimento[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { todos, result } = fn(this.readAll());
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(todos), "utf8");
      fs.renameSync(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async listar() {
    return ordenarPorTitulo(this.readAll()).map(resumoDoArquivo);
  }
  async obter(id: string) {
    return this.readAll().find((a) => a.id === id) ?? null;
  }
  async indice() {
    return ordenarPorTitulo(this.readAll().filter((a) => a.ativo)).map((a) => ({ titulo: a.titulo, descricao: a.descricao }));
  }
  async ativos() {
    return ordenarPorTitulo(this.readAll().filter((a) => a.ativo));
  }
  async criar(dados: NovoConhecimento, autor: Autor) {
    const agora = new Date().toISOString();
    return this.mutate<ArquivoDeConhecimento | FalhaAoGravar>((todos) => {
      if (todos.length >= MAX_ARQUIVOS_CONHECIMENTO) return { todos, result: "limite" };
      if (todos.some((a) => chaveDoTitulo(a.titulo) === chaveDoTitulo(dados.titulo))) return { todos, result: "titulo_repetido" };
      const novo: ArquivoDeConhecimento = {
        id: randomUUID(),
        ...dados,
        criadoEm: agora,
        atualizadoEm: agora,
        atualizadoPor: autor.email,
        atualizadoPorNome: autor.nome,
      };
      return { todos: [...todos, novo], result: novo };
    });
  }
  async alterar(id: string, mudanca: AlteracaoDoConhecimento, autor: Autor) {
    const agora = new Date().toISOString();
    return this.mutate<ArquivoDeConhecimento | null | "titulo_repetido">((todos) => {
      const atual = todos.find((a) => a.id === id);
      if (!atual) return { todos, result: null };
      if (mudanca.titulo !== undefined && todos.some((a) => a.id !== id && chaveDoTitulo(a.titulo) === chaveDoTitulo(mudanca.titulo!))) {
        return { todos, result: "titulo_repetido" };
      }
      const novo: ArquivoDeConhecimento = { ...atual, ...mudanca, atualizadoEm: agora, atualizadoPor: autor.email, atualizadoPorNome: autor.nome };
      return { todos: todos.map((a) => (a.id === id ? novo : a)), result: novo };
    });
  }
  async excluir(id: string) {
    return this.mutate((todos) => {
      const restantes = todos.filter((a) => a.id !== id);
      return { todos: restantes, result: restantes.length !== todos.length };
    });
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Linha {
  id: string;
  titulo: string;
  descricao: string;
  conteudo: string;
  caracteres: number;
  ativo: boolean;
  criado_em: string | Date;
  atualizado_em: string | Date;
  atualizado_por: string;
  atualizado_por_nome: string;
}
const iso = (v: string | Date) => new Date(v).toISOString();
const doBanco = (r: Linha): ArquivoDeConhecimento => ({
  id: r.id,
  titulo: r.titulo,
  descricao: r.descricao,
  conteudo: r.conteudo,
  ativo: r.ativo,
  criadoEm: iso(r.criado_em),
  atualizadoEm: iso(r.atualizado_em),
  atualizadoPor: r.atualizado_por,
  atualizadoPorNome: r.atualizado_por_nome,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ordem por título como na tela (o banco ordenaria pela regra de agrupamento dele). */
const porTitulo = <T extends { titulo: string }>(l: T[]) => ordenarPorTitulo(l);

class PostgresConhecimentoStore implements ConhecimentoStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS assistente_conhecimento (
          id uuid PRIMARY KEY,
          chave text NOT NULL UNIQUE,
          titulo text NOT NULL,
          descricao text NOT NULL,
          conteudo text NOT NULL,
          ativo boolean NOT NULL DEFAULT true,
          criado_em timestamptz NOT NULL,
          atualizado_em timestamptz NOT NULL,
          atualizado_por text NOT NULL,
          atualizado_por_nome text NOT NULL DEFAULT ''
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

  async listar() {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Omit<Linha, "conteudo">>`
      SELECT id, titulo, descricao, length(conteudo) AS caracteres, ativo, criado_em, atualizado_em, atualizado_por, atualizado_por_nome
      FROM assistente_conhecimento
    `;
    return porTitulo(rows.map((r) => ({ ...resumoDoArquivo(doBanco({ ...r, conteudo: "" })), caracteres: Number(r.caracteres) })));
  }
  async obter(id: string) {
    if (!UUID.test(id)) return null;
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Linha>`SELECT * FROM assistente_conhecimento WHERE id = ${id}`;
    return rows[0] ? doBanco(rows[0]) : null;
  }
  async indice() {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<ItemDoIndice>`SELECT titulo, descricao FROM assistente_conhecimento WHERE ativo`;
    return porTitulo(rows.map((r) => ({ titulo: r.titulo, descricao: r.descricao })));
  }
  async ativos() {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Linha>`SELECT * FROM assistente_conhecimento WHERE ativo`;
    return porTitulo(rows.map(doBanco));
  }
  async criar(dados: NovoConhecimento, autor: Autor) {
    await this.ensureSchema();
    const { rows: contagem } = await this.pool.sql<{ n: string }>`SELECT count(*)::text AS n FROM assistente_conhecimento`;
    if (Number(contagem[0]?.n ?? 0) >= MAX_ARQUIVOS_CONHECIMENTO) return "limite";
    const id = randomUUID();
    const agora = new Date().toISOString();
    const { rows } = await this.pool.sql<Linha>`
      INSERT INTO assistente_conhecimento (id, chave, titulo, descricao, conteudo, ativo, criado_em, atualizado_em, atualizado_por, atualizado_por_nome)
      VALUES (${id}, ${chaveDoTitulo(dados.titulo)}, ${dados.titulo}, ${dados.descricao}, ${dados.conteudo}, ${dados.ativo}, ${agora}, ${agora}, ${autor.email}, ${autor.nome})
      ON CONFLICT (chave) DO NOTHING
      RETURNING *
    `;
    return rows[0] ? doBanco(rows[0]) : "titulo_repetido";
  }
  async alterar(id: string, mudanca: AlteracaoDoConhecimento, autor: Autor) {
    const atual = await this.obter(id);
    if (!atual) return null;
    const novo = { ...atual, ...mudanca };
    try {
      const { rows } = await this.pool.sql<Linha>`
        UPDATE assistente_conhecimento SET
          chave = ${chaveDoTitulo(novo.titulo)},
          titulo = ${novo.titulo},
          descricao = ${novo.descricao},
          conteudo = ${novo.conteudo},
          ativo = ${novo.ativo},
          atualizado_em = ${new Date().toISOString()},
          atualizado_por = ${autor.email},
          atualizado_por_nome = ${autor.nome}
        WHERE id = ${id}
        RETURNING *
      `;
      return rows[0] ? doBanco(rows[0]) : null;
    } catch (e) {
      // 23505: violação de unicidade — o título novo é o de outro arquivo.
      if ((e as { code?: string }).code === "23505") return "titulo_repetido";
      throw e;
    }
  }
  async excluir(id: string) {
    if (!UUID.test(id)) return false;
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM assistente_conhecimento WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaConhecimentoStore?: ConhecimentoStore };

export function getConhecimentoStore(): ConhecimentoStore {
  if (!g.__gtaConhecimentoStore) {
    g.__gtaConhecimentoStore = getDbUrl()
      ? new PostgresConhecimentoStore()
      : new JsonConhecimentoStore(path.join(process.cwd(), "data", "assistente-conhecimento.json"));
  }
  return g.__gtaConhecimentoStore;
}
