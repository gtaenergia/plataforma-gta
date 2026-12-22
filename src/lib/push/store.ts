import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import type { InscricaoPush, NovaInscricao } from "./types";
import { getDbUrl } from "../tasks/postgres-store";

/**
 * Camada de dados das inscrições de push. Mesmo padrão das demais:
 * Postgres em produção, arquivo JSON local em desenvolvimento.
 *
 * A chave é o ENDPOINT, não o e-mail: uma pessoa tem uma inscrição por
 * aparelho, e o mesmo aparelho pode trocar de dono (computador compartilhado).
 * Salvar é sempre um "upsert" pelo endpoint, o que também conserta sozinho o
 * caso de alguém entrar com outra conta no mesmo navegador.
 */

export interface PushStore {
  /** Aparelhos que recebem os avisos da pessoa (os pausados ficam de fora). */
  listPara(email: string): Promise<InscricaoPush[]>;
  /** Cria ou atualiza pelo endpoint, já recebendo avisos. */
  salvar(data: NovaInscricao): Promise<void>;
  /**
   * Remove um aparelho SEM conferir o dono. Só para a limpeza automática de
   * inscrição morta, que roda no servidor a partir do 404/410 do serviço de
   * push — ali não há usuário na jogada.
   */
  remover(endpoint: string): Promise<boolean>;
  /** Remove só se a inscrição pertencer a esta pessoa. É o caminho da API. */
  removerDoDono(endpoint: string, email: string): Promise<boolean>;
  /** Suspende os avisos num aparelho, se ele for desta pessoa. */
  pausar(endpoint: string, email: string): Promise<void>;
  /**
   * Retoma os avisos num aparelho, se ele for desta pessoa (true). Se for de
   * outra, SUSPENDE: ela deixou a sessão vencer sem sair, e os avisos dela
   * continuariam aparecendo para quem acabou de entrar.
   */
  retomar(endpoint: string, email: string): Promise<boolean>;
  /** Suspende todos os aparelhos da pessoa: senha trocada ou conta desativada. */
  pausarTodasDe(email: string): Promise<void>;
  /** Apaga todos os aparelhos da pessoa: conta excluída. */
  removerTodasDe(email: string): Promise<void>;
  /** Deixa só os `maximo` aparelhos mais recentes da pessoa; saem primeiro os pausados. */
  podar(email: string, maximo: number): Promise<void>;
  /** Quantos aparelhos a pessoa tem ativos — alimenta o interruptor em /conta. */
  contarPara(email: string): Promise<number>;
}

const norm = (email: string) => email.trim().toLowerCase();

// ------------------------------------------------------------- JSON (dev)

export class JsonPushStore implements PushStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): InscricaoPush[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as InscricaoPush[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(items: InscricaoPush[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (items: InscricaoPush[]) => { items: InscricaoPush[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { items, result } = fn(this.readAll());
      this.writeAll(items);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async listPara(email: string) {
    const alvo = norm(email);
    return this.readAll().filter((i) => norm(i.email) === alvo && !i.pausada);
  }
  async salvar(data: NovaInscricao) {
    await this.mutate((items) => {
      const semEste = items.filter((i) => i.endpoint !== data.endpoint);
      return { items: [...semEste, { ...data, criadoEm: new Date().toISOString() }], result: undefined };
    });
  }
  async remover(endpoint: string) {
    return this.mutate((items) => {
      const next = items.filter((i) => i.endpoint !== endpoint);
      return { items: next, result: next.length !== items.length };
    });
  }
  async removerDoDono(endpoint: string, email: string) {
    const alvo = norm(email);
    return this.mutate((items) => {
      const next = items.filter((i) => !(i.endpoint === endpoint && norm(i.email) === alvo));
      return { items: next, result: next.length !== items.length };
    });
  }
  async pausar(endpoint: string, email: string) {
    const alvo = norm(email);
    await this.mutate((items) => ({
      items: items.map((i) => (i.endpoint === endpoint && norm(i.email) === alvo ? { ...i, pausada: true } : i)),
      result: undefined,
    }));
  }
  async retomar(endpoint: string, email: string) {
    const alvo = norm(email);
    return this.mutate((items) => {
      const i = items.find((x) => x.endpoint === endpoint);
      const minha = !!i && norm(i.email) === alvo;
      if (i) {
        i.pausada = !minha;
        if (minha) i.criadoEm = new Date().toISOString();
      }
      return { items, result: minha };
    });
  }
  async pausarTodasDe(email: string) {
    const alvo = norm(email);
    await this.mutate((items) => ({ items: items.map((i) => (norm(i.email) === alvo ? { ...i, pausada: true } : i)), result: undefined }));
  }
  async podar(email: string, maximo: number) {
    const alvo = norm(email);
    await this.mutate((items) => {
      const saem = new Set(
        items
          .filter((i) => norm(i.email) === alvo)
          .sort((a, b) => Number(a.pausada ?? false) - Number(b.pausada ?? false) || b.criadoEm.localeCompare(a.criadoEm))
          .slice(maximo)
          .map((i) => i.endpoint),
      );
      return { items: items.filter((i) => !saem.has(i.endpoint)), result: undefined };
    });
  }
  async removerTodasDe(email: string) {
    const alvo = norm(email);
    await this.mutate((items) => ({ items: items.filter((i) => norm(i.email) !== alvo), result: undefined }));
  }
  async contarPara(email: string) {
    return (await this.listPara(email)).length;
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  endpoint: string;
  p256dh: string;
  auth: string;
  email: string;
  aparelho: string;
  criado_em: string;
  pausada: boolean;
}
const rowTo = (r: Row): InscricaoPush => ({
  endpoint: r.endpoint,
  p256dh: r.p256dh,
  auth: r.auth,
  email: r.email,
  aparelho: r.aparelho ?? "",
  criadoEm: new Date(r.criado_em).toISOString(),
  pausada: r.pausada === true,
});

/** $1 endereço do aparelho · $2 e-mail de quem está na sessão · $3 agora. */
const SQL_RETOMAR = `
  UPDATE push_subscriptions SET
    pausada = (lower(email) <> $2),
    criado_em = CASE WHEN lower(email) = $2 THEN $3::timestamptz ELSE criado_em END
  WHERE endpoint = $1
  RETURNING lower(email) = $2 AS minha`;

/** $1 e-mail · $2 quantos ficam. */
export const SQL_PODAR = `
  DELETE FROM push_subscriptions WHERE endpoint IN (
    SELECT endpoint FROM push_subscriptions WHERE lower(email) = $1
    ORDER BY pausada, criado_em DESC OFFSET $2::int
  )`;

class PostgresPushStore implements PushStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          endpoint text PRIMARY KEY,
          p256dh text NOT NULL,
          auth text NOT NULL,
          email text NOT NULL,
          aparelho text NOT NULL DEFAULT '',
          criado_em timestamptz NOT NULL
        )
      `
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS push_subscriptions_email_idx ON push_subscriptions (lower(email))`)
        .then(() => this.pool.sql`ALTER TABLE push_subscriptions ADD COLUMN IF NOT EXISTS pausada boolean NOT NULL DEFAULT false`)
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada para sempre.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }
  async listPara(email: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`
      SELECT * FROM push_subscriptions WHERE lower(email) = ${norm(email)} AND NOT pausada
    `;
    return rows.map(rowTo);
  }
  async salvar(data: NovaInscricao) {
    await this.ensureSchema();
    // O mesmo navegador reemite o mesmo endpoint; o conflito é o caso normal,
    // não a exceção — inclusive quando outra pessoa entra no mesmo aparelho.
    await this.pool.sql`
      INSERT INTO push_subscriptions (endpoint, p256dh, auth, email, aparelho, criado_em)
      VALUES (${data.endpoint}, ${data.p256dh}, ${data.auth}, ${data.email}, ${data.aparelho}, ${new Date().toISOString()})
      ON CONFLICT (endpoint) DO UPDATE SET
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        email = EXCLUDED.email,
        aparelho = EXCLUDED.aparelho,
        criado_em = EXCLUDED.criado_em,
        pausada = false
    `;
  }
  async remover(endpoint: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`;
    return (rowCount ?? 0) > 0;
  }
  async removerDoDono(endpoint: string, email: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`
      DELETE FROM push_subscriptions WHERE endpoint = ${endpoint} AND lower(email) = ${norm(email)}
    `;
    return (rowCount ?? 0) > 0;
  }
  async pausar(endpoint: string, email: string) {
    await this.ensureSchema();
    await this.pool.sql`UPDATE push_subscriptions SET pausada = true WHERE endpoint = ${endpoint} AND lower(email) = ${norm(email)}`;
  }
  async retomar(endpoint: string, email: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.query<{ minha: boolean }>(SQL_RETOMAR, [endpoint, norm(email), new Date().toISOString()]);
    return rows[0]?.minha === true;
  }
  async pausarTodasDe(email: string) {
    await this.ensureSchema();
    await this.pool.sql`UPDATE push_subscriptions SET pausada = true WHERE lower(email) = ${norm(email)}`;
  }
  async podar(email: string, maximo: number) {
    await this.ensureSchema();
    await this.pool.query(SQL_PODAR, [norm(email), maximo]);
  }
  async removerTodasDe(email: string) {
    await this.ensureSchema();
    await this.pool.sql`DELETE FROM push_subscriptions WHERE lower(email) = ${norm(email)}`;
  }
  async contarPara(email: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<{ n: number }>`
      SELECT count(*)::int AS n FROM push_subscriptions WHERE lower(email) = ${norm(email)} AND NOT pausada
    `;
    return rows[0]?.n ?? 0;
  }
}

const g = globalThis as unknown as { __gtaPushStore?: PushStore };

export function getPushStore(): PushStore {
  if (!g.__gtaPushStore) {
    g.__gtaPushStore = getDbUrl()
      ? new PostgresPushStore()
      : new JsonPushStore(path.join(process.cwd(), "data", "push-subscriptions.json"));
  }
  return g.__gtaPushStore;
}

/**
 * Suspende os avisos em todos os aparelhos da pessoa. A sessão cai com a troca
 * da senha, mas a inscrição de push não depende dela: sem isto, um aparelho
 * inscrito por quem não devia seguiria recebendo os avisos. Cada um volta no
 * próximo login feito nele, com a senha nova.
 *
 * Chamar DEPOIS de avisar os sócios: o alerta de "senha redefinida" precisa
 * chegar ao celular justamente de quem é o alvo.
 */
export async function desligarAvisosDe(email: string): Promise<void> {
  await getPushStore()
    .pausarTodasDe(email)
    .catch((e) => console.error("Push: falha ao desligar os aparelhos —", e));
}

/** Conta excluída: os aparelhos saem com ela. */
export async function apagarAvisosDe(email: string): Promise<void> {
  await getPushStore()
    .removerTodasDe(email)
    .catch((e) => console.error("Push: falha ao apagar os aparelhos —", e));
}
