import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "@/lib/tasks/postgres-store";
import { tituloDaConversa } from "./regras";
import {
  ESTADO_INICIAL,
  type AnexoGuardado,
  type CartaoDaConversa,
  type Conversa,
  type EstadoDaConversa,
  type MensagemDaConversa,
} from "./tipos";

/**
 * Onde a conversa da proposta mora. Quatro coisas, cada uma no seu lugar:
 *
 * - a CONVERSA (número reservado, estado da proposta, trava de quem está
 *   conversando) — uma linha que muda;
 * - as MENSAGENS — só acrescentadas, nunca reescritas: a conversa é de todos,
 *   e duas pessoas escrevendo ao mesmo tempo não podem apagar o que a outra
 *   disse (a conversa da assistente regrava a lista inteira; esta não);
 * - os CARTÕES — a ação que a pessoa confirma; o clique vale uma vez só;
 * - os ANEXOS — o registro; o arquivo fica no Blob (ver anexos.ts).
 *
 * Produção: Postgres. Desenvolvimento: data/proposta-conversas.json.
 */

export interface NovaConversa {
  criadoPor: string;
  criadoPorNome: string;
  estado?: EstadoDaConversa;
  propostaId?: string;
  /** Proposta antiga trazida para a conversa: tenta manter o número dela. */
  seqPreferido?: { ano: number; seq: number };
  /**
   * Reserva o número (sem o preferido, ou com ele já usado por outra conversa).
   * Padrão: a contagem única das propostas (lib/propostas/numeracao.ts).
   */
  reservar?: () => Promise<{ ano: number; seq: number }>;
  agora?: Date;
}

export type NovaMensagem = Omit<MensagemDaConversa, "id" | "ordem" | "criadoEm">;

export interface ConversasStore {
  criar(n: NovaConversa): Promise<Conversa>;
  get(id: string): Promise<Conversa | null>;
  porProposta(propostaId: string): Promise<Conversa | null>;
  /** As mais recentes primeiro. */
  listar(limite: number): Promise<Conversa[]>;
  /** propostaId → conversaId, para as listas de Propostas e Aprovações. */
  conversasDasPropostas(): Promise<Record<string, string>>;
  salvarEstado(id: string, estado: EstadoDaConversa, propostaId?: string): Promise<Conversa | null>;
  /** Tira o vínculo com a proposta (ela foi excluída em Propostas) e grava o estado sem ela. */
  desvincularProposta(id: string, estado: EstadoDaConversa): Promise<Conversa | null>;
  /** Apaga a conversa e o que é dela no registro (mensagens, cartões, anexos). Os arquivos saem à parte. */
  excluir(id: string): Promise<boolean>;
  /** O maior número de conversa do ano (o piso da contagem única). */
  maiorNumeroDoAno(ano: number): Promise<number>;
  /** Reserva a conversa para uma resposta (ou uma ação). Falso = outra pessoa está conversando agora. */
  travar(id: string, email: string, segundos: number): Promise<boolean>;
  soltar(id: string, email: string): Promise<void>;

  acrescentar(conversaId: string, m: NovaMensagem): Promise<MensagemDaConversa>;
  mensagens(conversaId: string, depoisDe?: number): Promise<MensagemDaConversa[]>;

  criarCartao(c: Omit<CartaoDaConversa, "id" | "criadoEm" | "situacao">): Promise<CartaoDaConversa>;
  cartao(id: string): Promise<CartaoDaConversa | null>;
  cartoes(conversaId: string): Promise<CartaoDaConversa[]>;
  /** pendente → confirmado/cancelado, só se ainda estiver pendente. Nulo = já resolvido por alguém. */
  resolverCartao(id: string, situacao: "confirmado" | "cancelado", quem: { email: string; nome: string }): Promise<CartaoDaConversa | null>;
  atualizarCartao(id: string, patch: Partial<Pick<CartaoDaConversa, "situacao" | "resultado" | "destino" | "erro" | "resolvidoPor" | "resolvidoPorNome" | "resolvidoEm">>): Promise<CartaoDaConversa | null>;

  /** Falso = a conversa já tem `maximo` anexos, e este não ficou. */
  criarAnexo(a: AnexoGuardado, maximo?: number): Promise<boolean>;
  anexo(id: string): Promise<AnexoGuardado | null>;
  anexos(conversaId: string): Promise<AnexoGuardado[]>;
  guardarFileId(id: string, fileId: string | null): Promise<void>;
}

const UNICO = "23505";
const ehUnico = (e: unknown) => (e as { code?: string })?.code === UNICO;
/** A reserva padrão: a contagem única das propostas. Carregada na hora porque o contador consulta este armazenamento. */
const reservaPadrao = (agora: Date) => async () => (await import("@/lib/propostas/numeracao")).reservarNumero(agora);
const estadoLido = (v: unknown): EstadoDaConversa => {
  const e = (v && typeof v === "object" ? v : {}) as Partial<EstadoDaConversa>;
  return { ...ESTADO_INICIAL, ...e, dados: e.dados ?? {}, figuras: Array.isArray(e.figuras) ? e.figuras : [], versaoDocumento: e.versaoDocumento ?? 0 };
};

// ---------------------------------------------------------------- JSON (dev)

interface Arquivo {
  conversas: Conversa[];
  mensagens: (MensagemDaConversa & { conversaId: string })[];
  cartoes: CartaoDaConversa[];
  anexos: AnexoGuardado[];
}

class JsonConversasStore implements ConversasStore {
  private fila: Promise<unknown> = Promise.resolve();
  constructor(private arquivo: string) {}

  private ler(): Arquivo {
    try {
      const d = JSON.parse(fs.readFileSync(this.arquivo, "utf8")) as Partial<Arquivo>;
      return { conversas: d.conversas ?? [], mensagens: d.mensagens ?? [], cartoes: d.cartoes ?? [], anexos: d.anexos ?? [] };
    } catch {
      return { conversas: [], mensagens: [], cartoes: [], anexos: [] };
    }
  }
  private mudar<T>(fn: (d: Arquivo) => T): Promise<T> {
    const run = this.fila.then(() => {
      const d = this.ler();
      const r = fn(d);
      fs.mkdirSync(path.dirname(this.arquivo), { recursive: true });
      const tmp = `${this.arquivo}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(d, null, 2), "utf8");
      fs.renameSync(tmp, this.arquivo);
      return r;
    });
    this.fila = run.catch(() => undefined);
    return run;
  }

  async criar(n: NovaConversa) {
    const agora = n.agora ?? new Date();
    const reservar = n.reservar ?? reservaPadrao(agora);
    const estado = n.estado ?? ESTADO_INICIAL;
    let numero = n.seqPreferido ?? null;
    for (let tentativa = 0; tentativa < 8; tentativa++) {
      const alvo = numero ?? (await reservar());
      const criada = await this.mudar((d) => {
        const mesma = n.propostaId ? d.conversas.find((c) => c.propostaId === n.propostaId) : undefined;
        if (mesma) return mesma;
        if (d.conversas.some((c) => c.ano === alvo.ano && c.seq === alvo.seq)) return null;
        const c: Conversa = {
          id: crypto.randomUUID(),
          ano: alvo.ano,
          seq: alvo.seq,
          titulo: tituloDaConversa({ ano: alvo.ano, seq: alvo.seq, estado }),
          ...(n.propostaId ? { propostaId: n.propostaId } : {}),
          estado,
          criadoPor: n.criadoPor,
          criadoPorNome: n.criadoPorNome,
          criadoEm: agora.toISOString(),
          atualizadoEm: agora.toISOString(),
        };
        d.conversas.push(c);
        return c;
      });
      if (criada) return criada;
      // Número preferido já usado por outra conversa: segue com um reservado.
      numero = null;
    }
    throw new Error("Não foi possível reservar o número da proposta. Tente de novo.");
  }
  async get(id: string) {
    return this.ler().conversas.find((c) => c.id === id) ?? null;
  }
  async porProposta(propostaId: string) {
    return this.ler().conversas.find((c) => c.propostaId === propostaId) ?? null;
  }
  async listar(limite: number) {
    return [...this.ler().conversas].sort((a, b) => (a.atualizadoEm < b.atualizadoEm ? 1 : -1)).slice(0, limite);
  }
  async conversasDasPropostas() {
    return Object.fromEntries(this.ler().conversas.filter((c) => c.propostaId).map((c) => [c.propostaId!, c.id]));
  }
  async salvarEstado(id: string, estado: EstadoDaConversa, propostaId?: string) {
    return this.mudar((d) => {
      const c = d.conversas.find((x) => x.id === id);
      if (!c) return null;
      c.estado = estado;
      c.titulo = tituloDaConversa({ ano: c.ano, seq: c.seq, estado });
      if (propostaId) c.propostaId = propostaId;
      c.atualizadoEm = new Date().toISOString();
      return { ...c };
    });
  }
  async desvincularProposta(id: string, estado: EstadoDaConversa) {
    return this.mudar((d) => {
      const c = d.conversas.find((x) => x.id === id);
      if (!c) return null;
      c.estado = estado;
      c.titulo = tituloDaConversa({ ano: c.ano, seq: c.seq, estado });
      delete c.propostaId;
      c.atualizadoEm = new Date().toISOString();
      return { ...c };
    });
  }
  async excluir(id: string) {
    return this.mudar((d) => {
      const antes = d.conversas.length;
      d.conversas = d.conversas.filter((c) => c.id !== id);
      d.mensagens = d.mensagens.filter((m) => m.conversaId !== id);
      d.cartoes = d.cartoes.filter((c) => c.conversaId !== id);
      d.anexos = d.anexos.filter((a) => a.conversaId !== id);
      return d.conversas.length !== antes;
    });
  }
  async maiorNumeroDoAno(ano: number) {
    return Math.max(0, ...this.ler().conversas.filter((c) => c.ano === ano).map((c) => c.seq));
  }
  async travar(id: string, email: string, segundos: number) {
    return this.mudar((d) => {
      const c = d.conversas.find((x) => x.id === id);
      if (!c) return false;
      if (c.ocupadaAte && new Date(c.ocupadaAte).getTime() > Date.now()) return false;
      c.ocupadaPor = email;
      c.ocupadaAte = new Date(Date.now() + segundos * 1000).toISOString();
      return true;
    });
  }
  async soltar(id: string, email: string) {
    await this.mudar((d) => {
      const c = d.conversas.find((x) => x.id === id);
      if (c && c.ocupadaPor === email) {
        delete c.ocupadaPor;
        delete c.ocupadaAte;
      }
    });
  }

  async acrescentar(conversaId: string, m: NovaMensagem) {
    return this.mudar((d) => {
      const ordem = d.mensagens.reduce((mx, x) => Math.max(mx, x.ordem), 0) + 1;
      const nova = { ...m, id: crypto.randomUUID(), ordem, criadoEm: new Date().toISOString(), conversaId };
      d.mensagens.push(nova);
      const c = d.conversas.find((x) => x.id === conversaId);
      if (c) c.atualizadoEm = nova.criadoEm;
      const { conversaId: _c, ...resto } = nova;
      void _c;
      return resto;
    });
  }
  async mensagens(conversaId: string, depoisDe = 0) {
    return this.ler()
      .mensagens.filter((m) => m.conversaId === conversaId && m.ordem > depoisDe)
      .sort((a, b) => a.ordem - b.ordem)
      .map(({ conversaId: _c, ...m }) => {
        void _c;
        return m;
      });
  }

  async criarCartao(c: Omit<CartaoDaConversa, "id" | "criadoEm" | "situacao">) {
    return this.mudar((d) => {
      const novo: CartaoDaConversa = { ...c, id: crypto.randomUUID(), situacao: "pendente", criadoEm: new Date().toISOString() };
      d.cartoes.push(novo);
      return novo;
    });
  }
  async cartao(id: string) {
    return this.ler().cartoes.find((c) => c.id === id) ?? null;
  }
  async cartoes(conversaId: string) {
    return this.ler().cartoes.filter((c) => c.conversaId === conversaId);
  }
  async resolverCartao(id: string, situacao: "confirmado" | "cancelado", quem: { email: string; nome: string }) {
    return this.mudar((d) => {
      const c = d.cartoes.find((x) => x.id === id);
      if (!c || c.situacao !== "pendente") return null;
      Object.assign(c, { situacao, resolvidoPor: quem.email, resolvidoPorNome: quem.nome, resolvidoEm: new Date().toISOString() });
      delete c.erro;
      return { ...c };
    });
  }
  async atualizarCartao(id: string, patch: Partial<CartaoDaConversa>) {
    return this.mudar((d) => {
      const c = d.cartoes.find((x) => x.id === id);
      if (!c) return null;
      Object.assign(c, patch);
      for (const k of Object.keys(patch) as (keyof CartaoDaConversa)[]) if (patch[k] === undefined) delete c[k];
      return { ...c };
    });
  }

  async criarAnexo(a: AnexoGuardado, maximo = Infinity) {
    return this.mudar((d) => {
      if (d.anexos.filter((x) => x.conversaId === a.conversaId).length >= maximo) return false;
      d.anexos.push(a);
      return true;
    });
  }
  async anexo(id: string) {
    return this.ler().anexos.find((a) => a.id === id) ?? null;
  }
  async anexos(conversaId: string) {
    return this.ler()
      .anexos.filter((a) => a.conversaId === conversaId)
      .sort((a, b) => (a.enviadoEm < b.enviadoEm ? -1 : 1));
  }
  async guardarFileId(id: string, fileId: string | null) {
    await this.mudar((d) => {
      const a = d.anexos.find((x) => x.id === id);
      if (!a) return;
      if (fileId) a.fileId = fileId;
      else delete a.fileId;
    });
  }
}

// ------------------------------------------------------------ Postgres (prod)

interface LinhaConversa {
  id: string;
  ano: number;
  seq: number;
  titulo: string;
  proposta_id: string | null;
  estado: unknown;
  criado_por: string;
  criado_por_nome: string;
  criado_em: string;
  atualizado_em: string;
  ocupada_por: string | null;
  ocupada_ate: string | null;
}
const daConversa = (r: LinhaConversa): Conversa => ({
  id: r.id,
  ano: Number(r.ano),
  seq: Number(r.seq),
  titulo: r.titulo,
  ...(r.proposta_id ? { propostaId: r.proposta_id } : {}),
  estado: estadoLido(r.estado),
  criadoPor: r.criado_por,
  criadoPorNome: r.criado_por_nome,
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
  ...(r.ocupada_por ? { ocupadaPor: r.ocupada_por } : {}),
  ...(r.ocupada_ate ? { ocupadaAte: new Date(r.ocupada_ate).toISOString() } : {}),
});

interface LinhaMensagem {
  id: string;
  ordem: string | number;
  papel: MensagemDaConversa["papel"];
  autor_email: string;
  autor_nome: string;
  texto: string;
  anexos: unknown;
  cartoes: unknown;
  documento_versao: number | null;
  criado_em: string;
}
const lista = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const daMensagem = (r: LinhaMensagem): MensagemDaConversa => ({
  id: r.id,
  ordem: Number(r.ordem),
  papel: r.papel,
  autorEmail: r.autor_email,
  autorNome: r.autor_nome,
  texto: r.texto,
  anexos: lista(r.anexos),
  cartoes: lista(r.cartoes),
  ...(r.documento_versao != null ? { documentoVersao: Number(r.documento_versao) } : {}),
  criadoEm: new Date(r.criado_em).toISOString(),
});

class PostgresConversasStore implements ConversasStore {
  private pool: VercelPool;
  private pronto: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private esquema(): Promise<void> {
    if (!this.pronto) {
      this.pronto = (async () => {
        await this.pool.sql`
          CREATE TABLE IF NOT EXISTS proposta_conversas (
            id uuid PRIMARY KEY,
            ano integer NOT NULL,
            seq integer NOT NULL,
            titulo text NOT NULL,
            proposta_id uuid,
            estado jsonb NOT NULL,
            criado_por text NOT NULL,
            criado_por_nome text NOT NULL DEFAULT '',
            criado_em timestamptz NOT NULL,
            atualizado_em timestamptz NOT NULL,
            ocupada_por text,
            ocupada_ate timestamptz
          )`;
        // O número é único no ano: duas conversas abertas ao mesmo tempo não pegam a mesma referência.
        await this.pool.sql`CREATE UNIQUE INDEX IF NOT EXISTS proposta_conversas_ano_seq ON proposta_conversas (ano, seq)`;
        await this.pool.sql`CREATE UNIQUE INDEX IF NOT EXISTS proposta_conversas_proposta ON proposta_conversas (proposta_id) WHERE proposta_id IS NOT NULL`;
        await this.pool.sql`CREATE INDEX IF NOT EXISTS proposta_conversas_atualizado ON proposta_conversas (atualizado_em DESC)`;
        await this.pool.sql`
          CREATE TABLE IF NOT EXISTS proposta_conversa_mensagens (
            id uuid PRIMARY KEY,
            conversa_id uuid NOT NULL,
            ordem bigserial,
            papel text NOT NULL,
            autor_email text NOT NULL,
            autor_nome text NOT NULL DEFAULT '',
            texto text NOT NULL,
            anexos jsonb NOT NULL DEFAULT '[]',
            cartoes jsonb NOT NULL DEFAULT '[]',
            documento_versao integer,
            criado_em timestamptz NOT NULL
          )`;
        await this.pool.sql`CREATE INDEX IF NOT EXISTS proposta_conversa_mensagens_conversa ON proposta_conversa_mensagens (conversa_id, ordem)`;
        await this.pool.sql`
          CREATE TABLE IF NOT EXISTS proposta_conversa_cartoes (
            id uuid PRIMARY KEY,
            conversa_id uuid NOT NULL,
            situacao text NOT NULL,
            cartao jsonb NOT NULL,
            criado_em timestamptz NOT NULL
          )`;
        await this.pool.sql`CREATE INDEX IF NOT EXISTS proposta_conversa_cartoes_conversa ON proposta_conversa_cartoes (conversa_id)`;
        await this.pool.sql`
          CREATE TABLE IF NOT EXISTS proposta_conversa_anexos (
            id uuid PRIMARY KEY,
            conversa_id uuid NOT NULL,
            anexo jsonb NOT NULL,
            enviado_em timestamptz NOT NULL
          )`;
        await this.pool.sql`CREATE INDEX IF NOT EXISTS proposta_conversa_anexos_conversa ON proposta_conversa_anexos (conversa_id, enviado_em)`;
      })().catch((e) => {
        // Falhou no meio: a próxima chamada tenta de novo, em vez de deixar as tabelas inacessíveis até a função reiniciar.
        this.pronto = null;
        throw e;
      });
    }
    return this.pronto;
  }

  async criar(n: NovaConversa) {
    await this.esquema();
    const agora = n.agora ?? new Date();
    const reservar = n.reservar ?? reservaPadrao(agora);
    const estado = n.estado ?? ESTADO_INICIAL;
    let numero = n.seqPreferido ?? null;
    // O índice único (ano, seq) é a segunda barreira: o número vem reservado no
    // contador, mas o preferido de uma proposta antiga pode já ser de outra conversa.
    for (let tentativa = 0; tentativa < 8; tentativa++) {
      const { ano, seq } = numero ?? (await reservar());
      const id = crypto.randomUUID();
      try {
        const { rows } = await this.pool.sql<LinhaConversa>`
          INSERT INTO proposta_conversas (id, ano, seq, titulo, proposta_id, estado, criado_por, criado_por_nome, criado_em, atualizado_em)
          VALUES (${id}, ${ano}, ${seq}, ${tituloDaConversa({ ano, seq, estado })}, ${n.propostaId ?? null}, ${JSON.stringify(estado)},
                  ${n.criadoPor}, ${n.criadoPorNome}, ${agora.toISOString()}, ${agora.toISOString()})
          RETURNING *`;
        return daConversa(rows[0]);
      } catch (e) {
        if (!ehUnico(e)) throw e;
        // A mesma proposta numa corrida: fica a conversa que já existe.
        if (n.propostaId) {
          const existente = await this.porProposta(n.propostaId);
          if (existente) return existente;
        }
        numero = null;
      }
    }
    throw new Error("Não foi possível reservar o número da proposta. Tente de novo.");
  }
  async get(id: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<LinhaConversa>`SELECT * FROM proposta_conversas WHERE id = ${id}`;
    return rows[0] ? daConversa(rows[0]) : null;
  }
  async porProposta(propostaId: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<LinhaConversa>`SELECT * FROM proposta_conversas WHERE proposta_id = ${propostaId}`;
    return rows[0] ? daConversa(rows[0]) : null;
  }
  async listar(limite: number) {
    await this.esquema();
    const { rows } = await this.pool.sql<LinhaConversa>`SELECT * FROM proposta_conversas ORDER BY atualizado_em DESC LIMIT ${limite}`;
    return rows.map(daConversa);
  }
  async conversasDasPropostas() {
    await this.esquema();
    const { rows } = await this.pool.sql<{ id: string; proposta_id: string }>`SELECT id, proposta_id FROM proposta_conversas WHERE proposta_id IS NOT NULL`;
    return Object.fromEntries(rows.map((r) => [r.proposta_id, r.id]));
  }
  async salvarEstado(id: string, estado: EstadoDaConversa, propostaId?: string) {
    await this.esquema();
    const atual = await this.get(id);
    if (!atual) return null;
    const titulo = tituloDaConversa({ ano: atual.ano, seq: atual.seq, estado });
    const { rows } = await this.pool.sql<LinhaConversa>`
      UPDATE proposta_conversas
      SET estado = ${JSON.stringify(estado)}, titulo = ${titulo}, proposta_id = COALESCE(${propostaId ?? null}::uuid, proposta_id), atualizado_em = now()
      WHERE id = ${id} RETURNING *`;
    return rows[0] ? daConversa(rows[0]) : null;
  }
  async desvincularProposta(id: string, estado: EstadoDaConversa) {
    await this.esquema();
    const atual = await this.get(id);
    if (!atual) return null;
    const titulo = tituloDaConversa({ ano: atual.ano, seq: atual.seq, estado });
    const { rows } = await this.pool.sql<LinhaConversa>`
      UPDATE proposta_conversas SET estado = ${JSON.stringify(estado)}, titulo = ${titulo}, proposta_id = NULL, atualizado_em = now()
      WHERE id = ${id} RETURNING *`;
    return rows[0] ? daConversa(rows[0]) : null;
  }
  async excluir(id: string) {
    await this.esquema();
    // Sem transação (a plataforma não usa): a conversa sai primeiro, e assim
    // some das listas mesmo que a limpeza do resto falhe no meio.
    // O resto sai mesmo sem a conversa: limpa o que sobrou de uma exclusão interrompida ou de um envio que chegou depois.
    const { rowCount } = await this.pool.sql`DELETE FROM proposta_conversas WHERE id = ${id}`;
    await this.pool.sql`DELETE FROM proposta_conversa_mensagens WHERE conversa_id = ${id}`;
    await this.pool.sql`DELETE FROM proposta_conversa_cartoes WHERE conversa_id = ${id}`;
    await this.pool.sql`DELETE FROM proposta_conversa_anexos WHERE conversa_id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
  async maiorNumeroDoAno(ano: number) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ m: number | null }>`SELECT MAX(seq) AS m FROM proposta_conversas WHERE ano = ${ano}`;
    return Number(rows[0]?.m ?? 0);
  }
  async travar(id: string, email: string, segundos: number) {
    await this.esquema();
    const { rows } = await this.pool.sql`
      UPDATE proposta_conversas
      SET ocupada_por = ${email}, ocupada_ate = now() + make_interval(secs => ${segundos})
      WHERE id = ${id} AND (ocupada_ate IS NULL OR ocupada_ate < now())
      RETURNING id`;
    return rows.length > 0;
  }
  async soltar(id: string, email: string) {
    await this.esquema();
    await this.pool.sql`UPDATE proposta_conversas SET ocupada_por = NULL, ocupada_ate = NULL WHERE id = ${id} AND ocupada_por = ${email}`;
  }

  async acrescentar(conversaId: string, m: NovaMensagem) {
    await this.esquema();
    const { rows } = await this.pool.sql<LinhaMensagem>`
      INSERT INTO proposta_conversa_mensagens (id, conversa_id, papel, autor_email, autor_nome, texto, anexos, cartoes, documento_versao, criado_em)
      VALUES (${crypto.randomUUID()}, ${conversaId}, ${m.papel}, ${m.autorEmail}, ${m.autorNome}, ${m.texto},
              ${JSON.stringify(m.anexos)}, ${JSON.stringify(m.cartoes)}, ${m.documentoVersao ?? null}, now())
      RETURNING *`;
    await this.pool.sql`UPDATE proposta_conversas SET atualizado_em = now() WHERE id = ${conversaId}`;
    return daMensagem(rows[0]);
  }
  async mensagens(conversaId: string, depoisDe = 0) {
    await this.esquema();
    const { rows } = await this.pool.sql<LinhaMensagem>`
      SELECT * FROM proposta_conversa_mensagens WHERE conversa_id = ${conversaId} AND ordem > ${depoisDe} ORDER BY ordem ASC`;
    return rows.map(daMensagem);
  }

  async criarCartao(c: Omit<CartaoDaConversa, "id" | "criadoEm" | "situacao">) {
    await this.esquema();
    const novo: CartaoDaConversa = { ...c, id: crypto.randomUUID(), situacao: "pendente", criadoEm: new Date().toISOString() };
    await this.pool.sql`
      INSERT INTO proposta_conversa_cartoes (id, conversa_id, situacao, cartao, criado_em)
      VALUES (${novo.id}, ${novo.conversaId}, ${novo.situacao}, ${JSON.stringify(novo)}, ${novo.criadoEm})`;
    return novo;
  }
  async cartao(id: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ cartao: CartaoDaConversa }>`SELECT cartao FROM proposta_conversa_cartoes WHERE id = ${id}`;
    return rows[0]?.cartao ?? null;
  }
  async cartoes(conversaId: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ cartao: CartaoDaConversa }>`
      SELECT cartao FROM proposta_conversa_cartoes WHERE conversa_id = ${conversaId} ORDER BY criado_em ASC`;
    return rows.map((r) => r.cartao);
  }
  async resolverCartao(id: string, situacao: "confirmado" | "cancelado", quem: { email: string; nome: string }) {
    await this.esquema();
    const patch = { situacao, resolvidoPor: quem.email, resolvidoPorNome: quem.nome, resolvidoEm: new Date().toISOString() };
    // Um comando só: dois cliques ao mesmo tempo, só um vence.
    const { rows } = await this.pool.sql<{ cartao: CartaoDaConversa }>`
      UPDATE proposta_conversa_cartoes
      SET situacao = ${situacao}, cartao = (cartao - 'erro') || ${JSON.stringify(patch)}::jsonb
      WHERE id = ${id} AND situacao = 'pendente'
      RETURNING cartao`;
    return rows[0]?.cartao ?? null;
  }
  async atualizarCartao(id: string, patch: Partial<CartaoDaConversa>) {
    await this.esquema();
    const atual = await this.cartao(id);
    if (!atual) return null;
    const novo = { ...atual, ...patch } as CartaoDaConversa;
    for (const k of Object.keys(patch) as (keyof CartaoDaConversa)[]) if (patch[k] === undefined) delete novo[k];
    const { rows } = await this.pool.sql<{ cartao: CartaoDaConversa }>`
      UPDATE proposta_conversa_cartoes SET situacao = ${novo.situacao}, cartao = ${JSON.stringify(novo)} WHERE id = ${id} RETURNING cartao`;
    return rows[0]?.cartao ?? null;
  }

  async criarAnexo(a: AnexoGuardado, maximo?: number) {
    await this.esquema();
    await this.pool.sql`
      INSERT INTO proposta_conversa_anexos (id, conversa_id, anexo, enviado_em) VALUES (${a.id}, ${a.conversaId}, ${JSON.stringify(a)}, ${a.enviadoEm})`;
    if (maximo === undefined) return true;
    // Conta depois de gravar, já com este: dois registros simultâneos não passam juntos do limite.
    const { rows } = await this.pool.sql<{ n: string }>`SELECT count(*)::text AS n FROM proposta_conversa_anexos WHERE conversa_id = ${a.conversaId}`;
    if (Number(rows[0]?.n ?? 0) <= maximo) return true;
    await this.pool.sql`DELETE FROM proposta_conversa_anexos WHERE id = ${a.id}`;
    return false;
  }
  async anexo(id: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ anexo: AnexoGuardado }>`SELECT anexo FROM proposta_conversa_anexos WHERE id = ${id}`;
    return rows[0]?.anexo ?? null;
  }
  async anexos(conversaId: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ anexo: AnexoGuardado }>`
      SELECT anexo FROM proposta_conversa_anexos WHERE conversa_id = ${conversaId} ORDER BY enviado_em ASC`;
    return rows.map((r) => r.anexo);
  }
  async guardarFileId(id: string, fileId: string | null) {
    await this.esquema();
    if (fileId) {
      await this.pool.sql`UPDATE proposta_conversa_anexos SET anexo = anexo || ${JSON.stringify({ fileId })}::jsonb WHERE id = ${id}`;
    } else {
      await this.pool.sql`UPDATE proposta_conversa_anexos SET anexo = anexo - 'fileId' WHERE id = ${id}`;
    }
  }
}

const g = globalThis as unknown as { __gtaConversasProposta?: ConversasStore };

export function getConversasStore(): ConversasStore {
  if (!g.__gtaConversasProposta) {
    g.__gtaConversasProposta = getDbUrl()
      ? new PostgresConversasStore()
      : new JsonConversasStore(path.join(process.cwd(), "data", "proposta-conversas.json"));
  }
  return g.__gtaConversasProposta;
}
