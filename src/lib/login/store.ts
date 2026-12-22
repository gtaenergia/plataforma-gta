import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import { FALHAS_LIVRES, JANELA_ESQUECIMENTO, bloqueadoAte, chaveEmail, falhasVigentes, tabelaDePenalidades } from "./limite";
import { getDbUrl } from "../tasks/postgres-store";

/**
 * Contagem de tentativas de login. Mesmo padrão das demais camadas de dados:
 * Postgres em produção, arquivo JSON local em desenvolvimento.
 *
 * ## Por que no banco e não em memória
 *
 * Cada função sem servidor tem a própria memória e morre a qualquer momento.
 * Um contador em memória seria zerado a cada instância nova — e o atacante
 * ganharia tentativas de graça só por bater de novo. No banco, a contagem
 * vale para toda a aplicação.
 *
 * ## Por que reservar ANTES de conferir a senha
 *
 * A primeira versão lia a contagem, conferia a senha e só então gravava. Com
 * 60 tentativas ao mesmo tempo, as 60 liam "zero falhas" e as 60 eram avaliadas
 * — o freio só funcionava contra quem tentasse uma por vez (medido em
 * 22/12/2026). Agora `reservar` conta e decide num comando atômico: a tentativa
 * ocupa a vaga antes da conferência, e quem acerta devolve a sua.
 */

export interface TentativaLogin {
  falhas: number;
  /** Instante (ms) até o qual está bloqueado. 0 = livre. */
  bloqueadoAteMs: number;
  ultimaFalhaMs: number;
}

/** Uma tentativa contada. Guarda o que é preciso para desfazê-la por inteiro. */
export interface Reserva {
  /** Total de falhas, já com esta tentativa. */
  falhas: number;
  /** Instante desta tentativa. */
  agoraMs: number;
  /** Instante da falha anterior. null = não havia. */
  anteriorMs: number | null;
}

export interface LoginLimiteStore {
  ler(chaves: readonly string[]): Promise<Map<string, TentativaLogin>>;
  /**
   * Conta uma tentativa — ou devolve null se a chave está bloqueada (nesse
   * caso, nada é contado). Atômico: tentativas simultâneas entram em fila.
   */
  reservar(chave: string, agoraMs: number, livres?: number): Promise<Reserva | null>;
  /**
   * Desfaz a própria tentativa (quem acertou não é falha): a contagem, o
   * bloqueio que ela abriu e a data. Sem os dois últimos, com o IP do
   * escritório acima da tolerância, cada login CERTO bloquearia o colega
   * seguinte e renovaria a janela de esquecimento.
   */
  devolver(chave: string, reserva: Reserva, livres?: number): Promise<void>;
  limpar(chaves: readonly string[]): Promise<void>;
  /** Esquece as tentativas da conta, de qualquer IP ou aparelho, inclusive no cadeado. */
  limparDaConta(email: string): Promise<void>;
}

const VAZIO: TentativaLogin = { falhas: 0, bloqueadoAteMs: 0, ultimaFalhaMs: 0 };

// ------------------------------------------------------------- JSON (dev)

export class JsonLoginLimiteStore implements LoginLimiteStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Record<string, TentativaLogin> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  private writeAll(dados: Record<string, TentativaLogin>): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(dados, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate(fn: (d: Record<string, TentativaLogin>) => Record<string, TentativaLogin>): Promise<void> {
    const run = this.queue.then(() => {
      this.writeAll(fn(this.readAll()));
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async ler(chaves: readonly string[]) {
    const todos = this.readAll();
    return new Map(chaves.map((c) => [c, todos[c] ?? VAZIO]));
  }
  async reservar(chave: string, agoraMs: number, livres = FALHAS_LIVRES) {
    let reserva: Reserva | null = null;
    await this.mutate((d) => {
      const atual = d[chave] ?? VAZIO;
      if (atual.bloqueadoAteMs > agoraMs) return d;
      const falhas = falhasVigentes(atual.falhas, atual.ultimaFalhaMs, agoraMs) + 1;
      reserva = { falhas, agoraMs, anteriorMs: d[chave] ? atual.ultimaFalhaMs : null };
      return { ...d, [chave]: { falhas, bloqueadoAteMs: bloqueadoAte(falhas, agoraMs, livres), ultimaFalhaMs: agoraMs } };
    });
    return reserva;
  }
  async devolver(chave: string, reserva: Reserva, livres = FALHAS_LIVRES) {
    const { agoraMs, anteriorMs } = reserva;
    await this.mutate((d) => {
      const atual = d[chave];
      if (!atual) return d;
      const falhas = Math.max(0, atual.falhas - 1);
      // Ninguém tentou depois. A data sozinha não basta: duas tentativas podem
      // cair no mesmo milissegundo.
      const minha = atual.ultimaFalhaMs === agoraMs && atual.falhas === reserva.falhas;
      return {
        ...d,
        [chave]: {
          falhas,
          bloqueadoAteMs: minha || falhas <= livres ? 0 : atual.bloqueadoAteMs,
          ultimaFalhaMs: minha ? (anteriorMs ?? agoraMs) : atual.ultimaFalhaMs,
        },
      };
    });
  }
  async limpar(chaves: readonly string[]) {
    await this.mutate((d) => {
      const next = { ...d };
      for (const c of chaves) delete next[c];
      return next;
    });
  }
  async limparDaConta(email: string) {
    const c = chaveEmail(email);
    await this.mutate((d) =>
      Object.fromEntries(Object.entries(d).filter(([k]) => k !== c && k !== `fin:${c}` && !k.startsWith(`${c}|`))),
    );
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  chave: string;
  falhas: number;
  bloqueado_ate: string | null;
  ultima_falha: string;
}

/**
 * $1 chave · $2 agora · $3 janela de esquecimento (s) · $4 tabela de penalidades (s).
 *
 * `anterior` é a data que `SQL_DEVOLVER` repõe se a senha estiver certa. A
 * subconsulta lê a linha como estava quando o comando COMEÇOU; se outra
 * tentativa passou na frente enquanto esta esperava a trava, a contagem não
 * bate, volta null, e a data fica a de agora.
 */
export const SQL_RESERVAR = `
  INSERT INTO login_attempts (chave, falhas, bloqueado_ate, ultima_falha)
  VALUES ($1, 1, NULL, $2::timestamptz)
  ON CONFLICT (chave) DO UPDATE SET (falhas, bloqueado_ate, ultima_falha) = (
    SELECT c.n, CASE WHEN c.pena > 0 THEN $2::timestamptz + c.pena * interval '1 second' END, $2::timestamptz
    FROM (
      SELECT t.n, ($4::int[])[LEAST(t.n, cardinality($4::int[]))] AS pena
      FROM (
        SELECT CASE
          WHEN login_attempts.ultima_falha < $2::timestamptz - $3::int * interval '1 second' THEN 1
          ELSE login_attempts.falhas + 1
        END AS n
      ) t
    ) c
  )
  WHERE login_attempts.bloqueado_ate IS NULL OR login_attempts.bloqueado_ate <= $2::timestamptz
  RETURNING falhas, (
    SELECT a.ultima_falha FROM login_attempts a
    WHERE a.chave = $1 AND (login_attempts.falhas = 1 OR a.falhas = login_attempts.falhas - 1)
  ) AS anterior`;

/**
 * $1 chave · $2 tolerância · $3 instante da reserva · $4 falha anterior (ou null)
 * · $5 contagem da reserva. Data e contagem iguais às da reserva: ninguém tentou
 * depois, então o bloqueio e a data são os que ela mesma gravou.
 */
export const SQL_DEVOLVER = `
  UPDATE login_attempts SET
    falhas = GREATEST(falhas - 1, 0),
    bloqueado_ate = CASE WHEN (ultima_falha = $3::timestamptz AND falhas = $5::int) OR falhas - 1 <= $2::int THEN NULL ELSE bloqueado_ate END,
    ultima_falha = CASE WHEN ultima_falha = $3::timestamptz AND falhas = $5::int THEN COALESCE($4::timestamptz, ultima_falha) ELSE ultima_falha END
  WHERE chave = $1`;

/** $1 chave da pessoa (`chaveEmail`). */
export const SQL_LIMPAR_CONTA = `DELETE FROM login_attempts WHERE chave = $1 OR chave = 'fin:' || $1 OR starts_with(chave, $1 || '|')`;

class PostgresLoginLimiteStore implements LoginLimiteStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS login_attempts (
          chave text PRIMARY KEY,
          falhas integer NOT NULL DEFAULT 0,
          bloqueado_ate timestamptz,
          ultima_falha timestamptz NOT NULL
        )
      `
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }

  async ler(chaves: readonly string[]) {
    await this.ensureSchema();
    const { rows } = await this.pool.query<Row>(
      `SELECT * FROM login_attempts WHERE chave = ANY($1)`,
      [chaves as string[]],
    );
    const mapa = new Map<string, TentativaLogin>(chaves.map((c) => [c, VAZIO]));
    for (const r of rows) {
      mapa.set(r.chave, {
        falhas: Number(r.falhas ?? 0),
        bloqueadoAteMs: r.bloqueado_ate ? new Date(r.bloqueado_ate).getTime() : 0,
        ultimaFalhaMs: new Date(r.ultima_falha).getTime(),
      });
    }
    return mapa;
  }

  async reservar(chave: string, agoraMs: number, livres = FALHAS_LIVRES) {
    await this.ensureSchema();
    // Um comando só. O `ON CONFLICT DO UPDATE` trava a linha: a tentativa
    // seguinte espera esta terminar e enxerga a contagem já somada. O `WHERE`
    // recusa sem contar quando a chave está bloqueada (nenhuma linha volta).
    const { rows } = await this.pool.query<{ falhas: number; anterior: string | null }>(SQL_RESERVAR, [
      chave,
      new Date(agoraMs).toISOString(),
      JANELA_ESQUECIMENTO,
      tabelaDePenalidades(livres),
    ]);
    const linha = rows[0];
    if (!linha) return null;
    const falhas = Number(linha.falhas);
    // Varre o que já não conta mais. Um atacante trocando de IP criaria uma
    // linha nova a cada tentativa; sem isto a tabela cresceria para sempre.
    // Só na primeira contagem de uma chave: é quando a tabela cresce.
    if (falhas === 1) {
      await this.pool
        .query(`DELETE FROM login_attempts WHERE ultima_falha < now() - ($1 || ' seconds')::interval`, [
          String(JANELA_ESQUECIMENTO * 2),
        ])
        .catch(() => undefined);
    }
    return { falhas, agoraMs, anteriorMs: linha.anterior ? new Date(linha.anterior).getTime() : null };
  }

  async devolver(chave: string, { falhas, agoraMs, anteriorMs }: Reserva, livres = FALHAS_LIVRES) {
    await this.ensureSchema();
    await this.pool.query(SQL_DEVOLVER, [
      chave,
      livres,
      new Date(agoraMs).toISOString(),
      anteriorMs === null ? null : new Date(anteriorMs).toISOString(),
      falhas,
    ]);
  }

  async limpar(chaves: readonly string[]) {
    await this.ensureSchema();
    await this.pool.query(`DELETE FROM login_attempts WHERE chave = ANY($1)`, [chaves as string[]]);
  }

  async limparDaConta(email: string) {
    await this.ensureSchema();
    await this.pool.query(SQL_LIMPAR_CONTA, [chaveEmail(email)]);
  }
}

const g = globalThis as unknown as { __gtaLoginLimiteStore?: LoginLimiteStore };

export function getLoginLimiteStore(): LoginLimiteStore {
  if (!g.__gtaLoginLimiteStore) {
    g.__gtaLoginLimiteStore = getDbUrl()
      ? new PostgresLoginLimiteStore()
      : new JsonLoginLimiteStore(path.join(process.cwd(), "data", "login-attempts.json"));
  }
  return g.__gtaLoginLimiteStore;
}
