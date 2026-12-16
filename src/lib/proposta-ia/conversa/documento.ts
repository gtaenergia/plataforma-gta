import fs from "node:fs";
import path from "node:path";
import { renderDocx } from "@/lib/docx/generate";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA, type Proposta } from "@/lib/propostas/types";
import { getService } from "@/services/registry";
import type { LerImagem } from "../figuras";
import { lerDados, montarFormData, type DadosPropostaIa } from "../estado";
import { lerImagemDoAnexo } from "./imagens";
import { dadosDaPropostaIa, referenciaDaConversa } from "./regras";
import type { Conversa } from "./tipos";

/**
 * O documento da proposta montado no SERVIDOR: a prévia da conversa, o envio
 * para Aprovações e cada revisão nova. É o mesmo caminho do /api/gerar
 * (schema do serviço → mapper → molde), mais as figuras da conversa.
 */

type ComPosProcessar = { posProcessar?: (docx: Buffer, formData: unknown, ctx: { lerImagem?: LerImagem }) => Promise<Buffer> };

/** O formData que gera o documento: o da proposta com IA vem do estado; o do configurador, do que ele gerou. */
export function formDaProposta(p: Proposta): Record<string, unknown> | null {
  if (p.serviceKey === SERVICO_IA) {
    const d = lerDados(p.dados) as DadosPropostaIa;
    return d.rascunho ? montarFormData(d) : null;
  }
  return p.formGerado ?? null;
}

/** Monta o .docx a partir de um formData já no formato do serviço. */
export async function montarDocx(serviceKey: string, form: Record<string, unknown>, propostaId: string): Promise<{ buffer: Buffer; referencia: string; dados: Record<string, unknown> }> {
  const servico = getService(serviceKey);
  if (!servico) throw new Error("Serviço da proposta não encontrado.");
  const valido = servico.zodSchema.safeParse(form);
  if (!valido.success) throw new Error("Os dados da proposta não estão completos para gerar o documento.");
  const { data, patch } = servico.map(valido.data);
  const molde = fs.readFileSync(path.join(process.cwd(), servico.templateFile));
  let buffer = renderDocx(molde, data as Record<string, unknown>, patch);
  const pos = (servico as typeof servico & ComPosProcessar).posProcessar;
  if (pos) buffer = await pos(buffer, valido.data, { lerImagem: (anexoId) => lerImagemDoAnexo(propostaId, anexoId) });
  const dados = data as Record<string, unknown>;
  return { buffer, referencia: String(dados.referencia ?? ""), dados };
}

/**
 * Cria ou atualiza a proposta do histórico com o documento da conversa. A
 * proposta nasce no primeiro texto redigido (antes disso a conversa é só
 * conversa) e segue no formato da Proposta com IA, para Propostas, a prévia,
 * o /api/gerar e Aprovações funcionarem sem exceção.
 *
 * Proposta que foi para o configurador não é tocada aqui: lá quem manda é a
 * tela do configurador.
 */
export async function sincronizarProposta(c: Conversa, quem: { email: string }, hoje: string): Promise<Proposta | null> {
  if (!c.estado.documento) return null;
  const store = getPropostaStore();
  const dados = dadosDaPropostaIa(c, hoje);
  const cliente = c.estado.dados.clienteNome?.trim() || "—";
  const referencia = referenciaDaConversa(c) ?? "";
  if (c.propostaId) {
    const atual = await store.get(c.propostaId);
    if (atual && atual.serviceKey !== SERVICO_IA) return atual;
    if (atual) {
      // O elo com o CRM nunca se perde numa regravação.
      const negociacaoId = (atual.dados as { negociacaoId?: unknown }).negociacaoId;
      const comElo = typeof negociacaoId === "string" && negociacaoId && !dados.negociacaoId ? { ...dados, negociacaoId } : dados;
      // Documento mudou depois de gerado: volta a rascunho até a próxima revisão sair.
      return store.update(atual.id, { cliente, referencia, dados: comElo, status: "rascunho" });
    }
  }
  return store.create({ serviceKey: SERVICO_IA, cliente, referencia, status: "rascunho", dados, manual: false, criadoPor: c.criadoPor || quem.email });
}
