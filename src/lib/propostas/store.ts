import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createPool, type VercelPool } from "@vercel/postgres";
import { SERVICO_IA, SERVICO_OUTRO, type Proposta } from "./types";
import { prefixoDoTipo } from "@/lib/proposta-ia/catalogo";
import { getDbUrl } from "../tasks/postgres-store";
import { buildReference, clientSlug } from "../format";
import { anoDe, comNumero, numeroDosDados } from "./numero";
import { getService } from "@/services/registry";

const prefixo = (serviceKey: string) => getService(serviceKey)?.referencePrefix ?? serviceKey.toUpperCase();

/**
 * Prefixo da referência. Nos 12 serviços vem do registro; na proposta avulsa
 * ("outro") vem do nome que a pessoa digitou, senão o código sairia
 * GTA-2026-CLIENTE-OUTRO-001 e não diria de que serviço se trata.
 *
 * Usa a PRIMEIRA palavra, e não o nome inteiro cortado: "Consultoria
 * tarifária" vira CONSULTORIA, não CONSULTORIAT. Cortar no meio da palavra
 * deixa o código com cara de defeito, e os prefixos do registro são curtos e
 * inteiros ("SOLAR", "PROJSE", "EV").
 */
function prefixoDe(serviceKey: string, dados: Record<string, unknown>): string {
  if (serviceKey === SERVICO_OUTRO) {
    const bruto = typeof dados?.servicoOutro === "string" ? dados.servicoOutro : "";
    const nome = clientSlug(bruto.trim().split(/\s+/)[0] ?? "").slice(0, 12);
    if (nome) return nome;
  }
  // Proposta com IA: o prefixo do tipo de serviço escolhido, o mesmo que vai no .docx.
  if (serviceKey === SERVICO_IA && typeof dados?.tipoServico === "string" && dados.tipoServico.trim()) {
    return prefixoDoTipo(dados.tipoServico);
  }
  return prefixo(serviceKey);
}

/** O NNN de uma referência GTA-AAAA-…-NNN do ano pedido (0 = outro ano ou outro formato). */
function numeroDaReferencia(referencia: string | undefined, ano: number): number {
  const m = referencia?.match(/^GTA-(\d{4})-.+-(\d{1,6})$/);
  return m && Number(m[1]) === ano ? parseInt(m[2], 10) : 0;
}

/**
 * Referência automática (GTA-ANO-CLIENTE-PREFIXO-NNN) a partir do número já
 * gravado em `dados` (o mesmo que vai no .docx). Sem o ano gravado (proposta
 * de antes da contagem única), vale o ano de hoje.
 */
function referenciaAuto(serviceKey: string, cliente: string, dados: Record<string, unknown>): string {
  const n = numeroDosDados(dados);
  if (!n) return "";
  return buildReference(prefixoDe(serviceKey, dados), cliente || "cliente", n.seq, n.ano ?? anoDe());
}

/**
 * Proposta nova sem referência digitada e sem número: reserva o número na
 * contagem única do ano (./numeracao.ts). Carregado só aqui, porque o
 * contador consulta este armazenamento para achar o piso.
 */
async function comNumeroReservado<T extends { serviceKey: string; referencia: string; dados: Record<string, unknown> }>(data: T): Promise<T> {
  if (data.referencia?.trim() || numeroDosDados(data.dados)) return data;
  const { reservarNumero } = await import("./numeracao");
  return { ...data, dados: comNumero(data.serviceKey, data.dados ?? {}, await reservarNumero()) };
}

/**
 * Camada de dados das Propostas (histórico/rascunhos). Mesmo padrão de Tarefas:
 * Postgres em produção, arquivo JSON local em desenvolvimento.
 */

export type PatchDaProposta = Partial<Omit<Proposta, "id" | "formGerado">> & { formGerado?: Record<string, unknown> | null };

export interface PropostaStore {
  list(): Promise<Proposta[]>;
  get(id: string): Promise<Proposta | null>;
  create(data: Omit<Proposta, "id" | "criadoEm" | "atualizadoEm">): Promise<Proposta>;
  /** `formGerado: null` apaga o formulário gerado (a proposta mudou de serviço). */
  update(id: string, patch: PatchDaProposta): Promise<Proposta | null>;
  remove(id: string): Promise<boolean>;
  /** O maior NNN entre as referências do ano, de qualquer serviço (o piso da contagem única). */
  maiorNumeroDoAno(ano: number): Promise<number>;
}

// ------------------------------------------------------------- JSON (dev)

class JsonPropostaStore implements PropostaStore {
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private file: string) {}

  private readAll(): Proposta[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as Proposta[]) : [];
    } catch {
      return [];
    }
  }
  private writeAll(items: Proposta[]): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), "utf8");
    fs.renameSync(tmp, this.file);
  }
  private mutate<T>(fn: (items: Proposta[]) => { items: Proposta[]; result: T }): Promise<T> {
    const run = this.queue.then(() => {
      const { items, result } = fn(this.readAll());
      this.writeAll(items);
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async list() {
    return this.readAll().sort((a, b) => (a.atualizadoEm < b.atualizadoEm ? 1 : -1));
  }
  async get(id: string) {
    return this.readAll().find((p) => p.id === id) ?? null;
  }
  async create(entrada: Omit<Proposta, "id" | "criadoEm" | "atualizadoEm">) {
    const data = await comNumeroReservado(entrada);
    const now = new Date().toISOString();
    return this.mutate((items) => {
      const referencia = data.referencia?.trim() ? data.referencia : referenciaAuto(data.serviceKey, data.cliente, data.dados);
      const p: Proposta = { ...data, referencia, id: crypto.randomUUID(), criadoEm: now, atualizadoEm: now };
      return { items: [...items, p], result: p };
    });
  }
  async maiorNumeroDoAno(ano: number) {
    return Math.max(0, ...this.readAll().map((p) => numeroDaReferencia(p.referencia, ano)));
  }
  async update(id: string, patch: PatchDaProposta) {
    return this.mutate((items) => {
      const i = items.findIndex((p) => p.id === id);
      if (i < 0) return { items, result: null };
      const { formGerado, ...resto } = patch;
      const updated: Proposta = { ...items[i], ...resto, id, atualizadoEm: new Date().toISOString() };
      if (formGerado === null) delete updated.formGerado;
      else if (formGerado !== undefined) updated.formGerado = formGerado;
      const next = [...items];
      next[i] = updated;
      return { items: next, result: updated };
    });
  }
  async remove(id: string) {
    return this.mutate((items) => {
      const next = items.filter((p) => p.id !== id);
      return { items: next, result: next.length !== items.length };
    });
  }
}

// --------------------------------------------------------- Postgres (prod)

interface Row {
  id: string;
  service_key: string;
  cliente: string;
  referencia: string;
  status: string;
  dados: Record<string, unknown>;
  form_gerado: Record<string, unknown> | null;
  manual: boolean | null;
  criado_por: string;
  criado_em: string;
  atualizado_em: string;
}
const rowToProposta = (r: Row): Proposta => ({
  id: r.id,
  serviceKey: r.service_key,
  cliente: r.cliente,
  referencia: r.referencia,
  status: r.status as Proposta["status"],
  dados: r.dados ?? {},
  formGerado: r.form_gerado ?? undefined,
  // `?? false`: as linhas gravadas antes da coluna existir voltam null.
  manual: r.manual ?? false,
  criadoPor: r.criado_por,
  criadoEm: new Date(r.criado_em).toISOString(),
  atualizadoEm: new Date(r.atualizado_em).toISOString(),
});

class PostgresPropostaStore implements PropostaStore {
  private pool: VercelPool;
  private ready: Promise<void> | null = null;
  constructor() {
    this.pool = createPool({ connectionString: getDbUrl() });
  }
  private ensureSchema(): Promise<void> {
    if (!this.ready) {
      this.ready = this.pool.sql`
        CREATE TABLE IF NOT EXISTS propostas (
          id uuid PRIMARY KEY,
          service_key text NOT NULL,
          cliente text NOT NULL,
          referencia text NOT NULL DEFAULT '',
          status text NOT NULL DEFAULT 'rascunho',
          dados jsonb NOT NULL DEFAULT '{}',
          form_gerado jsonb,
          criado_por text NOT NULL,
          criado_em timestamptz NOT NULL,
          atualizado_em timestamptz NOT NULL
        )
      `
        .then(() => this.pool.sql`ALTER TABLE propostas ADD COLUMN IF NOT EXISTS form_gerado jsonb`)
        .then(() => this.pool.sql`ALTER TABLE propostas ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false`)
        .then(() => undefined);
    }
    return this.ready;
  }
  async list() {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM propostas ORDER BY atualizado_em DESC`;
    return rows.map(rowToProposta);
  }
  async get(id: string) {
    await this.ensureSchema();
    const { rows } = await this.pool.sql<Row>`SELECT * FROM propostas WHERE id = ${id}`;
    return rows[0] ? rowToProposta(rows[0]) : null;
  }
  async create(entrada: Omit<Proposta, "id" | "criadoEm" | "atualizadoEm">) {
    await this.ensureSchema();
    const data = await comNumeroReservado(entrada);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const referencia = data.referencia?.trim() ? data.referencia : referenciaAuto(data.serviceKey, data.cliente, data.dados);
    await this.pool.sql`
      INSERT INTO propostas (id, service_key, cliente, referencia, status, dados, form_gerado, manual, criado_por, criado_em, atualizado_em)
      VALUES (${id}, ${data.serviceKey}, ${data.cliente}, ${referencia}, ${data.status},
              ${JSON.stringify(data.dados)}::jsonb, ${data.formGerado ? JSON.stringify(data.formGerado) : null}::jsonb,
              ${data.manual}, ${data.criadoPor}, ${now}, ${now})
    `;
    return { ...data, referencia, id, criadoEm: now, atualizadoEm: now };
  }
  async maiorNumeroDoAno(ano: number) {
    await this.ensureSchema();
    // Pelo ano escrito na referência, e não pela data de criação: é o ano que vai no documento.
    const { rows } = await this.pool.sql<{ referencia: string }>`
      SELECT referencia FROM propostas WHERE referencia LIKE ${`GTA-${ano}-%`}
    `;
    return Math.max(0, ...rows.map((r) => numeroDaReferencia(r.referencia, ano)));
  }
  async update(id: string, patch: PatchDaProposta) {
    await this.ensureSchema();
    const atualizadoEm = new Date().toISOString();
    const dadosJson = patch.dados === undefined ? null : JSON.stringify(patch.dados);
    const formGeradoJson = patch.formGerado == null ? null : JSON.stringify(patch.formGerado);
    const apagarForm = patch.formGerado === null;
    const { rows } = await this.pool.sql<Row>`
      UPDATE propostas SET
        service_key = COALESCE(${patch.serviceKey ?? null}::text, service_key),
        cliente = COALESCE(${patch.cliente ?? null}::text, cliente),
        referencia = COALESCE(${patch.referencia ?? null}::text, referencia),
        status = COALESCE(${patch.status ?? null}::text, status),
        dados = COALESCE(${dadosJson}::jsonb, dados),
        form_gerado = CASE WHEN ${apagarForm}::boolean THEN NULL ELSE COALESCE(${formGeradoJson}::jsonb, form_gerado) END,
        manual = COALESCE(${patch.manual ?? null}::boolean, manual),
        atualizado_em = ${atualizadoEm}
      WHERE id = ${id}
      RETURNING *
    `;
    return rows[0] ? rowToProposta(rows[0]) : null;
  }
  async remove(id: string) {
    await this.ensureSchema();
    const { rowCount } = await this.pool.sql`DELETE FROM propostas WHERE id = ${id}`;
    return (rowCount ?? 0) > 0;
  }
}

const g = globalThis as unknown as { __gtaPropostaStore?: PropostaStore };

export function getPropostaStore(): PropostaStore {
  if (!g.__gtaPropostaStore) {
    g.__gtaPropostaStore = getDbUrl()
      ? new PostgresPropostaStore()
      : new JsonPropostaStore(path.join(process.cwd(), "data", "propostas.json"));
  }
  return g.__gtaPropostaStore;
}
