import fs from "node:fs";
import path from "node:path";
import { createPool, type VercelPool } from "@vercel/postgres";
import { getDbUrl } from "../tasks/postgres-store";
import { leituraNova, pendente, resumoDaLeitura, type LeituraDoDocumento, type ResumoDaLeitura, type TrabalhoDaLeitura } from "./na-assistente";

/**
 * Onde fica a leitura de cada documento para a assistente (ver
 * `na-assistente.ts`). Produção: tabela `documento_leituras`, criada no
 * primeiro uso. Desenvolvimento: data/documentos-leituras.json.
 *
 * Quem lê pega o trabalho com `pegarPendente` (uma reserva com prazo: duas
 * funções nunca leem o mesmo documento ao mesmo tempo) e grava com `gravar`,
 * que só vale se a versão ainda for a lida: um arquivo trocado no meio da
 * leitura descarta o que foi lido da versão anterior.
 */
export interface LeiturasStore {
  /** Todas, sem o conteúdo. */
  listar(): Promise<ResumoDaLeitura[]>;
  obter(documentoId: string): Promise<LeituraDoDocumento | null>;
  /** As que a assistente lê (prontas e não tiradas dela), com o conteúdo — só as dos documentos dados. */
  prontas(documentoIds: string[]): Promise<LeituraDoDocumento[]>;
  /** Põe (ou volta) o documento na fila, do zero, na versão dada ("" = a que estiver lá). Mantém `fora`. */
  enfileirar(documentoId: string, versao: string): Promise<void>;
  /** Põe na fila só se o documento ainda não tem leitura. `true` = pôs. */
  criarSeNaoHouver(documentoId: string): Promise<boolean>;
  /** Reserva um trabalho pendente até `ateIso`, já contando a tentativa. `null` = nada a fazer. */
  pegarPendente(agoraIso: string, ateIso: string): Promise<LeituraDoDocumento | null>;
  /** Grava o trabalho se a versão ainda for `versaoEsperada`. `false` = a versão mudou (ou a leitura sumiu). */
  gravar(documentoId: string, versaoEsperada: string, trabalho: TrabalhoDaLeitura): Promise<boolean>;
  /** Tira da assistente (ou devolve). `false` = não há leitura. */
  definirFora(documentoId: string, fora: boolean): Promise<boolean>;
  remover(documentoId: string): Promise<boolean>;
  /** Há trabalho que ninguém está fazendo agora. */
  temPendente(agoraIso: string): Promise<boolean>;
}

const doTrabalho = (atual: LeituraDoDocumento, t: TrabalhoDaLeitura): LeituraDoDocumento => ({ ...t, documentoId: atual.documentoId, fora: atual.fora });

// ------------------------------------------------------------- JSON (dev)

export class JsonLeiturasStore implements LeiturasStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private ler(): LeituraDoDocumento[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as LeituraDoDocumento[]) : [];
    } catch {
      return [];
    }
  }
  private mudar<T>(fn: (todas: LeituraDoDocumento[]) => { todas: LeituraDoDocumento[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { todas, result } = fn(this.ler());
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(todas), "utf8");
      fs.renameSync(tmp, this.file);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async listar() {
    return this.ler().map(resumoDaLeitura);
  }
  async obter(documentoId: string) {
    return this.ler().find((l) => l.documentoId === documentoId) ?? null;
  }
  async prontas(documentoIds: string[]) {
    const ids = new Set(documentoIds);
    return this.ler().filter((l) => ids.has(l.documentoId) && l.situacao === "pronta" && !l.fora);
  }
  async enfileirar(documentoId: string, versao: string) {
    await this.mudar((todas) => {
      const agora = new Date().toISOString();
      const atual = todas.find((l) => l.documentoId === documentoId);
      const nova = { ...leituraNova(documentoId, versao, agora), fora: atual?.fora ?? false };
      return { todas: [...todas.filter((l) => l.documentoId !== documentoId), nova], result: undefined };
    });
  }
  async criarSeNaoHouver(documentoId: string) {
    return this.mudar((todas) => {
      if (todas.some((l) => l.documentoId === documentoId)) return { todas, result: false };
      return { todas: [...todas, leituraNova(documentoId, "", new Date().toISOString())], result: true };
    });
  }
  async pegarPendente(agoraIso: string, ateIso: string) {
    return this.mudar((todas) => {
      const livre = todas.filter((l) => pendente(l, agoraIso)).sort((a, b) => a.atualizadoEm.localeCompare(b.atualizadoEm))[0];
      if (!livre) return { todas, result: null };
      const pega: LeituraDoDocumento = { ...livre, situacao: "lendo", ocupadoAte: ateIso, tentativas: livre.tentativas + 1, atualizadoEm: agoraIso };
      return { todas: todas.map((l) => (l.documentoId === livre.documentoId ? pega : l)), result: pega };
    });
  }
  async gravar(documentoId: string, versaoEsperada: string, trabalho: TrabalhoDaLeitura) {
    return this.mudar((todas) => {
      const atual = todas.find((l) => l.documentoId === documentoId);
      if (!atual || atual.versao !== versaoEsperada) return { todas, result: false };
      return { todas: todas.map((l) => (l === atual ? doTrabalho(atual, trabalho) : l)), result: true };
    });
  }
  async definirFora(documentoId: string, fora: boolean) {
    return this.mudar((todas) => {
      const atual = todas.find((l) => l.documentoId === documentoId);
      if (!atual) return { todas, result: false };
      return { todas: todas.map((l) => (l === atual ? { ...l, fora } : l)), result: true };
    });
  }
  async remover(documentoId: string) {
    return this.mudar((todas) => {
      const resto = todas.filter((l) => l.documentoId !== documentoId);
      return { todas: resto, result: resto.length !== todas.length };
    });
  }
  async temPendente(agoraIso: string) {
    return this.ler().some((l) => pendente(l, agoraIso));
  }
}

// ------------------------------------------------------------- Postgres (produção)

interface Linha {
  documento_id: string;
  versao: string;
  situacao: LeituraDoDocumento["situacao"];
  motivo: string;
  descricao: string;
  conteudo: string;
  paginas: number;
  proxima_pagina: number;
  passo: number;
  fora: boolean;
  tentativas: number;
  ocupado_ate: Date | string | null;
  lido_em: Date | string | null;
  atualizado_em: Date | string;
}

const iso = (v: Date | string | null): string | null => (v == null ? null : v instanceof Date ? v.toISOString() : new Date(v).toISOString());

function doBanco(r: Linha): LeituraDoDocumento {
  return {
    documentoId: r.documento_id,
    versao: r.versao,
    situacao: r.situacao,
    motivo: r.motivo,
    descricao: r.descricao,
    conteudo: r.conteudo,
    paginas: Number(r.paginas),
    proximaPagina: Number(r.proxima_pagina),
    passo: Number(r.passo),
    fora: r.fora,
    tentativas: Number(r.tentativas),
    ocupadoAte: iso(r.ocupado_ate),
    lidoEm: iso(r.lido_em),
    atualizadoEm: iso(r.atualizado_em)!,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class PostgresLeiturasStore implements LeiturasStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private esquema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS documento_leituras (
          documento_id uuid PRIMARY KEY,
          versao text NOT NULL DEFAULT '',
          situacao text NOT NULL,
          motivo text NOT NULL DEFAULT '',
          descricao text NOT NULL DEFAULT '',
          conteudo text NOT NULL DEFAULT '',
          caracteres integer NOT NULL DEFAULT 0,
          paginas integer NOT NULL DEFAULT 0,
          proxima_pagina integer NOT NULL DEFAULT 1,
          passo integer NOT NULL DEFAULT 4,
          fora boolean NOT NULL DEFAULT false,
          tentativas integer NOT NULL DEFAULT 0,
          ocupado_ate timestamptz,
          lido_em timestamptz,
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

  async listar() {
    await this.esquema();
    // Sem o texto: a assistente lê esta lista a cada pergunta. O tamanho vem da coluna própria
    // (length() abriria cada texto guardado).
    const { rows } = await this.pool.sql<Omit<Linha, "conteudo"> & { caracteres: number }>`
      SELECT documento_id, versao, situacao, motivo, descricao, '' AS conteudo, caracteres, paginas, proxima_pagina, passo,
             fora, tentativas, ocupado_ate, lido_em, atualizado_em
      FROM documento_leituras
    `;
    return rows.map((r) => ({ ...resumoDaLeitura(doBanco({ ...r, conteudo: "" })), caracteres: Number(r.caracteres) }));
  }
  async obter(documentoId: string) {
    if (!UUID.test(documentoId)) return null;
    await this.esquema();
    const { rows } = await this.pool.sql<Linha>`SELECT * FROM documento_leituras WHERE documento_id = ${documentoId}`;
    return rows[0] ? doBanco(rows[0]) : null;
  }
  async prontas(documentoIds: string[]) {
    const ids = documentoIds.filter((id) => UUID.test(id));
    if (ids.length === 0) return [];
    await this.esquema();
    const { rows } = await this.pool.query<Linha>(
      "SELECT * FROM documento_leituras WHERE documento_id = ANY($1::uuid[]) AND situacao = 'pronta' AND NOT fora",
      [ids],
    );
    return rows.map(doBanco);
  }
  async enfileirar(documentoId: string, versao: string) {
    await this.esquema();
    const n = leituraNova(documentoId, versao, new Date().toISOString());
    await this.pool.sql`
      INSERT INTO documento_leituras (documento_id, versao, situacao, motivo, descricao, conteudo, paginas, proxima_pagina, passo, fora, tentativas, ocupado_ate, lido_em, atualizado_em)
      VALUES (${documentoId}, ${n.versao}, ${n.situacao}, '', '', '', 0, 1, ${n.passo}, false, 0, NULL, NULL, ${n.atualizadoEm})
      ON CONFLICT (documento_id) DO UPDATE SET
        versao = EXCLUDED.versao, situacao = EXCLUDED.situacao, motivo = '', descricao = '', conteudo = '', caracteres = 0, paginas = 0, proxima_pagina = 1,
        passo = EXCLUDED.passo, tentativas = 0, ocupado_ate = NULL, lido_em = NULL, atualizado_em = EXCLUDED.atualizado_em
    `;
  }
  async criarSeNaoHouver(documentoId: string) {
    await this.esquema();
    const n = leituraNova(documentoId, "", new Date().toISOString());
    const { rowCount } = await this.pool.sql`
      INSERT INTO documento_leituras (documento_id, versao, situacao, passo, atualizado_em)
      VALUES (${documentoId}, '', ${n.situacao}, ${n.passo}, ${n.atualizadoEm})
      ON CONFLICT (documento_id) DO NOTHING
    `;
    return (rowCount ?? 0) > 0;
  }
  async pegarPendente(agoraIso: string, ateIso: string) {
    await this.esquema();
    // Uma instrução só: o SELECT ... FOR UPDATE SKIP LOCKED garante que duas funções não pegam o mesmo documento.
    const { rows } = await this.pool.sql<Linha>`
      UPDATE documento_leituras SET situacao = 'lendo', ocupado_ate = ${ateIso}, tentativas = tentativas + 1, atualizado_em = ${agoraIso}
      WHERE documento_id = (
        SELECT documento_id FROM documento_leituras
        WHERE situacao IN ('na_fila', 'lendo') AND (ocupado_ate IS NULL OR ocupado_ate < ${agoraIso})
        ORDER BY atualizado_em
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      AND situacao IN ('na_fila', 'lendo') AND (ocupado_ate IS NULL OR ocupado_ate < ${agoraIso})
      RETURNING *
    `;
    return rows[0] ? doBanco(rows[0]) : null;
  }
  async gravar(documentoId: string, versaoEsperada: string, t: TrabalhoDaLeitura) {
    await this.esquema();
    const { rowCount } = await this.pool.sql`
      UPDATE documento_leituras SET
        versao = ${t.versao}, situacao = ${t.situacao}, motivo = ${t.motivo}, descricao = ${t.descricao}, conteudo = ${t.conteudo}, caracteres = ${t.conteudo.length},
        paginas = ${t.paginas}, proxima_pagina = ${t.proximaPagina}, passo = ${t.passo}, tentativas = ${t.tentativas},
        ocupado_ate = ${t.ocupadoAte}, lido_em = ${t.lidoEm}, atualizado_em = ${t.atualizadoEm}
      WHERE documento_id = ${documentoId} AND versao = ${versaoEsperada}
    `;
    return (rowCount ?? 0) > 0;
  }
  async definirFora(documentoId: string, fora: boolean) {
    if (!UUID.test(documentoId)) return false;
    await this.esquema();
    const { rowCount } = await this.pool.sql`UPDATE documento_leituras SET fora = ${fora} WHERE documento_id = ${documentoId}`;
    return (rowCount ?? 0) > 0;
  }
  async remover(documentoId: string) {
    if (!UUID.test(documentoId)) return false;
    await this.esquema();
    const { rowCount } = await this.pool.sql`DELETE FROM documento_leituras WHERE documento_id = ${documentoId}`;
    return (rowCount ?? 0) > 0;
  }
  async temPendente(agoraIso: string) {
    await this.esquema();
    const { rows } = await this.pool.sql<{ ha: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM documento_leituras WHERE situacao IN ('na_fila', 'lendo') AND (ocupado_ate IS NULL OR ocupado_ate < ${agoraIso})
      ) AS ha
    `;
    return Boolean(rows[0]?.ha);
  }
}

const g = globalThis as unknown as { __gtaLeiturasStore?: LeiturasStore };

export function getLeiturasStore(): LeiturasStore {
  if (!g.__gtaLeiturasStore) {
    g.__gtaLeiturasStore = getDbUrl() ? new PostgresLeiturasStore() : new JsonLeiturasStore(path.join(process.cwd(), "data", "documentos-leituras.json"));
  }
  return g.__gtaLeiturasStore;
}
