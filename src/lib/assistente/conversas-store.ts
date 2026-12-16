import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import { MAX_CONVERSAS, type Conversa, type MensagemGuardada, type ResumoDaConversa } from "./conversas";

/**
 * Onde as conversas do assistente ficam guardadas (ver `conversas.ts`).
 * Produção: tabela `assistente_conversas`. Desenvolvimento:
 * data/assistente-conversas.json.
 *
 * Toda operação recebe o e-mail de quem pede e só enxerga as conversas dessa
 * pessoa: a conversa de outra pessoa é, para todos os efeitos, inexistente —
 * inclusive para o administrador.
 */
export interface ConversasStore {
  /** As conversas da pessoa, da mais recente para a mais antiga. */
  listar(usuarioEmail: string): Promise<ResumoDaConversa[]>;
  obter(usuarioEmail: string, id: string): Promise<Conversa | null>;
  /**
   * Cria ou atualiza. `null` quando o id já é de uma conversa de OUTRA pessoa.
   * Conversa sem mudança não tem a data atualizada (não sobe na lista à toa).
   * Depois de gravar, a pessoa fica só com as `MAX_CONVERSAS` mais recentes.
   */
  salvar(usuarioEmail: string, id: string, titulo: string, mensagens: MensagemGuardada[]): Promise<Conversa | null>;
  excluir(usuarioEmail: string, id: string): Promise<boolean>;
  /** Todas as conversas da pessoa — quando a conta é excluída. */
  excluirDaPessoa(usuarioEmail: string): Promise<void>;
}

interface Registro extends Conversa {
  usuarioEmail: string;
}

const email = (s: string) => s.trim().toLowerCase();
const resumo = (r: Pick<Conversa, "id" | "titulo" | "mensagens" | "atualizadoEm">): ResumoDaConversa => ({
  id: r.id,
  titulo: r.titulo,
  mensagens: r.mensagens.length,
  atualizadoEm: r.atualizadoEm,
});
const semDono = ({ usuarioEmail: _dono, ...conversa }: Registro): Conversa => {
  void _dono;
  return conversa;
};
const maisRecente = (a: { atualizadoEm: string }, b: { atualizadoEm: string }) => (a.atualizadoEm < b.atualizadoEm ? 1 : a.atualizadoEm > b.atualizadoEm ? -1 : 0);

// ------------------------------------------------------------- JSON (dev)

class JsonConversasStore implements ConversasStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Registro[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Registro[]) : [];
    } catch {
      return [];
    }
  }
  private mutate<T>(fn: (todas: Registro[]) => { todas: Registro[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { todas, result } = fn(this.readAll());
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(todas), "utf8");
      fs.renameSync(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async listar(usuarioEmail: string) {
    const quem = email(usuarioEmail);
    return this.readAll().filter((r) => r.usuarioEmail === quem).sort(maisRecente).slice(0, MAX_CONVERSAS).map(resumo);
  }
  async obter(usuarioEmail: string, id: string) {
    const r = this.readAll().find((x) => x.id === id && x.usuarioEmail === email(usuarioEmail));
    return r ? semDono(r) : null;
  }
  async salvar(usuarioEmail: string, id: string, titulo: string, mensagens: MensagemGuardada[]) {
    const quem = email(usuarioEmail);
    const agora = new Date().toISOString();
    return this.mutate((todas) => {
      const atual = todas.find((r) => r.id === id);
      if (atual && atual.usuarioEmail !== quem) return { todas, result: null };
      const mudou = !atual || JSON.stringify(atual.mensagens) !== JSON.stringify(mensagens);
      const registro: Registro = {
        id,
        usuarioEmail: quem,
        titulo,
        mensagens,
        criadoEm: atual?.criadoEm ?? agora,
        atualizadoEm: mudou ? agora : atual!.atualizadoEm,
      };
      const outras = todas.filter((r) => r.id !== id);
      const daPessoa = [registro, ...outras.filter((r) => r.usuarioEmail === quem)].sort(maisRecente);
      const ficam = new Set(daPessoa.slice(0, MAX_CONVERSAS).map((r) => r.id));
      return {
        todas: [...outras.filter((r) => r.usuarioEmail !== quem), ...daPessoa.filter((r) => ficam.has(r.id))],
        result: ficam.has(id) ? semDono(registro) : null,
      };
    });
  }
  async excluir(usuarioEmail: string, id: string) {
    const quem = email(usuarioEmail);
    return this.mutate((todas) => {
      const restantes = todas.filter((r) => !(r.id === id && r.usuarioEmail === quem));
      return { todas: restantes, result: restantes.length !== todas.length };
    });
  }
  async excluirDaPessoa(usuarioEmail: string) {
    const quem = email(usuarioEmail);
    await this.mutate((todas) => ({ todas: todas.filter((r) => r.usuarioEmail !== quem), result: undefined }));
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Linha {
  id: string;
  titulo: string;
  mensagens: MensagemGuardada[];
  quantidade: number;
  criado_em: string;
  atualizado_em: string;
}
const iso = (v: string | Date) => new Date(v).toISOString();

class PostgresConversasStore implements ConversasStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS assistente_conversas (
          id uuid PRIMARY KEY,
          usuario_email text NOT NULL,
          titulo text NOT NULL,
          mensagens jsonb NOT NULL,
          quantidade integer NOT NULL,
          criado_em timestamptz NOT NULL,
          atualizado_em timestamptz NOT NULL
        )
      `
        .then(() => this.pool.sql`CREATE INDEX IF NOT EXISTS assistente_conversas_pessoa_idx ON assistente_conversas (usuario_email, atualizado_em DESC)`)
        .then(() => undefined)
        // Blip transitório no cold start não pode virar rejeição cacheada para sempre.
        .catch((e) => {
          this.ready = null;
          throw e;
        });
    }
    return this.ready;
  }

  async listar(usuarioEmail: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Pick<Linha, "id" | "titulo" | "quantidade" | "atualizado_em">>`
      SELECT id, titulo, quantidade, atualizado_em FROM assistente_conversas
      WHERE usuario_email = ${email(usuarioEmail)}
      ORDER BY atualizado_em DESC LIMIT ${MAX_CONVERSAS}
    `;
    return rows.map((r) => ({ id: r.id, titulo: r.titulo, mensagens: r.quantidade, atualizadoEm: iso(r.atualizado_em) }));
  }
  async obter(usuarioEmail: string, id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Linha>`
      SELECT id, titulo, mensagens, quantidade, criado_em, atualizado_em FROM assistente_conversas
      WHERE id = ${id} AND usuario_email = ${email(usuarioEmail)}
    `;
    const r = rows[0];
    return r ? { id: r.id, titulo: r.titulo, mensagens: r.mensagens, criadoEm: iso(r.criado_em), atualizadoEm: iso(r.atualizado_em) } : null;
  }
  async salvar(usuarioEmail: string, id: string, titulo: string, mensagens: MensagemGuardada[]) {
    await this.ensureSchema();
    const quem = email(usuarioEmail);
    const agora = new Date().toISOString();
    // A conversa de outra pessoa com o mesmo id não é tocada: o WHERE do
    // conflito falha e nada volta. Sem mudança nas mensagens, a data fica.
    const { rows } = await this.pool.sql<Pick<Linha, "criado_em" | "atualizado_em">>`
      INSERT INTO assistente_conversas (id, usuario_email, titulo, mensagens, quantidade, criado_em, atualizado_em)
      VALUES (${id}, ${quem}, ${titulo}, ${JSON.stringify(mensagens)}::jsonb, ${mensagens.length}, ${agora}, ${agora})
      ON CONFLICT (id) DO UPDATE SET
        titulo = EXCLUDED.titulo,
        mensagens = EXCLUDED.mensagens,
        quantidade = EXCLUDED.quantidade,
        atualizado_em = CASE WHEN assistente_conversas.mensagens = EXCLUDED.mensagens
                             THEN assistente_conversas.atualizado_em ELSE EXCLUDED.atualizado_em END
      WHERE assistente_conversas.usuario_email = EXCLUDED.usuario_email
      RETURNING criado_em, atualizado_em
    `;
    if (!rows[0]) return null;
    await this.pool.sql`
      DELETE FROM assistente_conversas
      WHERE usuario_email = ${quem}
        AND id NOT IN (
          SELECT id FROM assistente_conversas WHERE usuario_email = ${quem}
          ORDER BY atualizado_em DESC LIMIT ${MAX_CONVERSAS}
        )
    `;
    return { id, titulo, mensagens, criadoEm: iso(rows[0].criado_em), atualizadoEm: iso(rows[0].atualizado_em) };
  }
  async excluir(usuarioEmail: string, id: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM assistente_conversas WHERE id = ${id} AND usuario_email = ${email(usuarioEmail)}`;
    return (rowCount ?? 0) > 0;
  }
  async excluirDaPessoa(usuarioEmail: string) {
    await this.ensureSchema();
    await this.pool.sql`DELETE FROM assistente_conversas WHERE usuario_email = ${email(usuarioEmail)}`;
  }
}

const g = globalThis as unknown as { __gtaConversasStore?: ConversasStore };

export function getConversasStore(): ConversasStore {
  if (!g.__gtaConversasStore) {
    g.__gtaConversasStore = getDbUrl()
      ? new PostgresConversasStore()
      : new JsonConversasStore(path.join(process.cwd(), "data", "assistente-conversas.json"));
  }
  return g.__gtaConversasStore;
}
