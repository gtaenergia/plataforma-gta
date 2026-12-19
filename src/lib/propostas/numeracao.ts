import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import { getPropostaStore } from "./store";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { anoDe, type Numero } from "./numero";

export { anoDe, comNumero, numeroDaProposta, numeroDosDados, type Numero } from "./numero";

/**
 * Número das propostas (o NNN de GTA-AAAA-CLIENTE-PREFIXO-NNN).
 *
 * Decisão do dono (19/12/2026): uma contagem ÚNICA no ano para todas as
 * propostas — a conversa da Proposta com IA e os doze configuradores — e o
 * ano é o da abertura. Antes cada serviço contava por conta própria e a
 * conversa tinha outra série, e o mesmo prefixo e número saíam duas vezes.
 *
 * O número é RESERVADO num contador por ano, numa operação só: duas pessoas
 * ao mesmo tempo nunca recebem o mesmo, e excluir a última proposta não o
 * devolve. O piso é o maior número já usado no ano (nas referências das
 * propostas e nas conversas), + 1: assim a contagem começa acima do que já
 * existe e acompanha uma referência digitada à mão.
 *
 * Nenhum outro caminho calcula número por conta própria: o armazenamento das
 * propostas reserva quando a proposta nasce sem número, e a conversa reserva
 * ao abrir.
 */

/** O maior número já usado no ano, em qualquer serviço. */
async function maiorUsado(ano: number): Promise<number> {
  const [propostas, conversas] = await Promise.all([
    getPropostaStore().maiorNumeroDoAno(ano),
    getConversasStore().maiorNumeroDoAno(ano),
  ]);
  return Math.max(propostas, conversas, 0);
}

interface Contador {
  /** Reserva o próximo número do ano: o maior entre o último reservado + 1 e o piso. */
  reservar(ano: number, piso: number): Promise<number>;
  /** O último reservado no ano (0 = nenhum). */
  ultimo(ano: number): Promise<number>;
}

class ContadorJson implements Contador {
  private fila: Promise<unknown> = Promise.resolve();
  constructor(private arquivo: string) {}
  private ler(): Record<string, number> {
    try {
      const d = JSON.parse(fs.readFileSync(this.arquivo, "utf8"));
      return d && typeof d === "object" ? (d as Record<string, number>) : {};
    } catch {
      return {};
    }
  }
  async reservar(ano: number, piso: number) {
    const run = this.fila.then(() => {
      const d = this.ler();
      const n = Math.max((d[ano] ?? 0) + 1, piso);
      d[ano] = n;
      fs.mkdirSync(path.dirname(this.arquivo), { recursive: true });
      const tmp = `${this.arquivo}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(d, null, 2), "utf8");
      fs.renameSync(tmp, this.arquivo);
      return n;
    });
    this.fila = run.catch(() => undefined);
    return run;
  }
  async ultimo(ano: number) {
    return this.ler()[ano] ?? 0;
  }
}

class ContadorPostgres implements Contador {
  private pool: VercelPool;
  private pronto: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private esquema() {
    if (!this.pronto) {
      this.pronto = this.pool.sql`
        CREATE TABLE IF NOT EXISTS proposta_numeracao (ano integer PRIMARY KEY, ultimo integer NOT NULL)
      `.then(
        () => undefined,
        (e) => {
          this.pronto = null;
          throw e;
        },
      );
    }
    return this.pronto;
  }
  async reservar(ano: number, piso: number) {
    await this.esquema();
    // Uma instrução só: a linha do ano fica travada durante a atualização, e
    // duas reservas simultâneas saem com números diferentes.
    const { rows } = await this.pool.sql<{ ultimo: number }>`
      INSERT INTO proposta_numeracao AS n (ano, ultimo) VALUES (${ano}, ${piso})
      ON CONFLICT (ano) DO UPDATE SET ultimo = GREATEST(n.ultimo + 1, EXCLUDED.ultimo)
      RETURNING ultimo
    `;
    return Number(rows[0].ultimo);
  }
  async ultimo(ano: number) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ ultimo: number }>`SELECT ultimo FROM proposta_numeracao WHERE ano = ${ano}`;
    return Number(rows[0]?.ultimo ?? 0);
  }
}

const g = globalThis as unknown as { __gtaPropostaNumeracao?: Contador };
function contador(): Contador {
  if (!g.__gtaPropostaNumeracao) {
    g.__gtaPropostaNumeracao = getDbUrl()
      ? new ContadorPostgres()
      : new ContadorJson(path.join(process.cwd(), "data", "proposta-numeracao.json"));
  }
  return g.__gtaPropostaNumeracao;
}

/** Reserva o número de uma proposta nova. Nunca devolve o mesmo duas vezes no ano. */
export async function reservarNumero(agora: Date = new Date()): Promise<Numero> {
  const ano = anoDe(agora);
  const piso = (await maiorUsado(ano)) + 1;
  return { ano, seq: await contador().reservar(ano, piso) };
}

/**
 * O número que a próxima reserva deve dar, sem reservar. É o que o
 * configurador mostra ao abrir; o número de verdade sai quando a proposta é
 * salva pela primeira vez (e é o mesmo, salvo se outra pessoa salvou antes).
 */
export async function proximoNumero(agora: Date = new Date()): Promise<Numero> {
  const ano = anoDe(agora);
  const [usado, ultimo] = await Promise.all([maiorUsado(ano), contador().ultimo(ano)]);
  return { ano, seq: Math.max(usado, ultimo) + 1 };
}
