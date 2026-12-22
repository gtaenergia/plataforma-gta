import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import type { UsoDeTokens } from "./config";

/**
 * O registro de uso do assistente: uma linha por pergunta, com quem perguntou,
 * quando e quantos tokens ela consumiu. Serve a duas coisas — o limite de
 * perguntas por pessoa e a estimativa de gasto do mês (`GET /api/assistente`,
 * para o administrador; desde 15/12/2026 a tela não a mostra mais).
 *
 * O texto das conversas não passa por aqui: é guardado, só para a própria
 * pessoa, em `conversas-store.ts`.
 *
 * A linha nasce no início da pergunta (com zeros) e recebe os tokens no fim:
 * assim a pergunta ainda em curso já conta no limite.
 *
 * Cada uso da API tem a sua tabela (`ORIGENS`): o assistente e a redação de
 * propostas têm limites e estimativas de gasto separados.
 */

const ORIGENS = {
  assistente: { tabela: "assistente_uso", arquivo: "assistente-uso.json" },
  proposta: { tabela: "proposta_ia_uso", arquivo: "proposta-ia-uso.json" },
  // A leitura dos documentos de Documentos para a assistente (ver `lib/documentos/leitura-para-assistente.ts`).
  documentos: { tabela: "documento_leituras_uso", arquivo: "documentos-leituras-uso.json" },
} as const;
export type OrigemDeUso = keyof typeof ORIGENS;

export interface ResumoDeUso {
  perguntas: number;
  tokens: UsoDeTokens;
}

export interface UsoStore {
  iniciar(usuarioEmail: string): Promise<string>;
  concluir(id: string, uso: UsoDeTokens, rodadas: number): Promise<void>;
  /** Tira a linha de uma pergunta que foi recusada antes de chegar ao modelo. */
  desfazer(id: string): Promise<void>;
  /** Perguntas da pessoa desde o instante dado (ISO). */
  contarDesde(usuarioEmail: string, desdeIso: string): Promise<number>;
  /** Tudo o que foi usado, por todos, desde o instante dado (ISO). */
  resumoDesde(desdeIso: string): Promise<ResumoDeUso>;
}

interface Linha extends UsoDeTokens {
  id: string;
  usuarioEmail: string;
  criadoEm: string;
  rodadas: number;
}

const email = (s: string) => s.trim().toLowerCase();

// ------------------------------------------------------------- JSON (dev)

class JsonUsoStore implements UsoStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Linha[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Linha[]) : [];
    } catch {
      return [];
    }
  }
  private mutate<T>(fn: (linhas: Linha[]) => { linhas: Linha[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { linhas, result } = fn(this.readAll());
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(linhas), "utf8");
      fs.renameSync(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async iniciar(usuarioEmail: string) {
    const linha: Linha = {
      id: crypto.randomUUID(), usuarioEmail: email(usuarioEmail), criadoEm: new Date().toISOString(),
      entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0, rodadas: 0,
    };
    return this.mutate((linhas) => ({ linhas: [...linhas, linha], result: linha.id }));
  }
  async concluir(id: string, uso: UsoDeTokens, rodadas: number) {
    await this.mutate((linhas) => ({ linhas: linhas.map((l) => (l.id === id ? { ...l, ...uso, rodadas } : l)), result: undefined }));
  }
  async desfazer(id: string) {
    await this.mutate((linhas) => ({ linhas: linhas.filter((l) => l.id !== id), result: undefined }));
  }
  async contarDesde(usuarioEmail: string, desdeIso: string) {
    const quem = email(usuarioEmail);
    return this.readAll().filter((l) => l.usuarioEmail === quem && l.criadoEm >= desdeIso).length;
  }
  async resumoDesde(desdeIso: string) {
    const linhas = this.readAll().filter((l) => l.criadoEm >= desdeIso);
    const soma = (campo: keyof UsoDeTokens) => linhas.reduce((s, l) => s + (l[campo] ?? 0), 0);
    return {
      perguntas: linhas.length,
      tokens: { entrada: soma("entrada"), saida: soma("saida"), cacheLeitura: soma("cacheLeitura"), cacheEscrita: soma("cacheEscrita") },
    };
  }
}

// --------------------------------------------------------- Postgres (prod)

class PostgresUsoStore implements UsoStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  /** Nome fixo, vindo de `ORIGENS` — nunca de entrada de usuário. */
  constructor(private tabela: string) {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool
        .query(`
          CREATE TABLE IF NOT EXISTS ${this.tabela} (
            id uuid PRIMARY KEY,
            usuario_email text NOT NULL,
            criado_em timestamptz NOT NULL,
            entrada integer NOT NULL DEFAULT 0,
            saida integer NOT NULL DEFAULT 0,
            cache_leitura integer NOT NULL DEFAULT 0,
            cache_escrita integer NOT NULL DEFAULT 0,
            rodadas integer NOT NULL DEFAULT 0
          )
        `)
        .then(() => this.pool.query(`CREATE INDEX IF NOT EXISTS ${this.tabela}_criado_idx ON ${this.tabela} (criado_em)`))
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada para sempre.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }

  async iniciar(usuarioEmail: string) {
    await this.ensureSchema();
    const id = crypto.randomUUID();
    await this.pool.query(`INSERT INTO ${this.tabela} (id, usuario_email, criado_em) VALUES ($1, $2, $3)`, [id, email(usuarioEmail), new Date().toISOString()]);
    return id;
  }
  async concluir(id: string, uso: UsoDeTokens, rodadas: number) {
    await this.ensureSchema();
    await this.pool.query(
      `UPDATE ${this.tabela} SET entrada = $1, saida = $2, cache_leitura = $3, cache_escrita = $4, rodadas = $5 WHERE id = $6`,
      [uso.entrada, uso.saida, uso.cacheLeitura, uso.cacheEscrita, rodadas, id],
    );
  }
  async desfazer(id: string) {
    await this.ensureSchema();
    await this.pool.query(`DELETE FROM ${this.tabela} WHERE id = $1`, [id]);
  }
  async contarDesde(usuarioEmail: string, desdeIso: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${this.tabela} WHERE usuario_email = $1 AND criado_em >= $2`,
      [email(usuarioEmail), desdeIso],
    );
    return Number(rows[0]?.n ?? 0);
  }
  async resumoDesde(desdeIso: string) {
    await this.ensureSchema();
    // bigint e sum() chegam como texto no driver: converte-se aqui.
    const { rows } = await this.pool.query<Record<"n" | "entrada" | "saida" | "leitura" | "escrita", string>>(
      `SELECT count(*)::text AS n,
              COALESCE(sum(entrada), 0)::text AS entrada, COALESCE(sum(saida), 0)::text AS saida,
              COALESCE(sum(cache_leitura), 0)::text AS leitura, COALESCE(sum(cache_escrita), 0)::text AS escrita
       FROM ${this.tabela} WHERE criado_em >= $1`,
      [desdeIso],
    );
    const r = rows[0];
    return {
      perguntas: Number(r?.n ?? 0),
      tokens: { entrada: Number(r?.entrada ?? 0), saida: Number(r?.saida ?? 0), cacheLeitura: Number(r?.leitura ?? 0), cacheEscrita: Number(r?.escrita ?? 0) },
    };
  }
}

const g = globalThis as unknown as { __gtaUsoStores?: Partial<Record<OrigemDeUso, UsoStore>> };

export function getUsoStore(origem: OrigemDeUso = "assistente"): UsoStore {
  const stores = (g.__gtaUsoStores ??= {});
  if (!stores[origem]) {
    const { tabela, arquivo } = ORIGENS[origem];
    stores[origem] = getDbUrl() ? new PostgresUsoStore(tabela) : new JsonUsoStore(path.join(process.cwd(), "data", arquivo));
  }
  return stores[origem]!;
}

const HORA_MS = 60 * 60 * 1000;

/**
 * Ocupa um lugar na cota da pessoa por hora. Nulo = a cota acabou.
 *
 * Registra primeiro e conta depois, já com a própria linha: contar antes
 * deixaria pedidos simultâneos verem todos a mesma conta e passarem juntos. No
 * limite exato, dois pedidos ao mesmo tempo podem ser recusados os dois; passar
 * do limite, nunca. A linha recusada sai: ela não é uma pergunta feita.
 */
export async function reservarUso(uso: UsoStore, usuarioEmail: string, limitePorHora: number): Promise<string | null> {
  const id = await uso.iniciar(usuarioEmail);
  if ((await uso.contarDesde(usuarioEmail, new Date(Date.now() - HORA_MS).toISOString())) <= limitePorHora) return id;
  await uso.desfazer(id);
  return null;
}
