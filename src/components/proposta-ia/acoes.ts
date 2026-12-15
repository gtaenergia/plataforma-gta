"use client";

import { SERVICO_IA, type Proposta } from "@/lib/propostas/types";
import { ANEXO_MAX_BYTES } from "@/lib/proposta-ia/config";
import { montarFormData, type AnexoProposta, type DadosPropostaIa } from "@/lib/proposta-ia/estado";

/** Envia um arquivo (PDF ou imagem) para a leitura e devolve o anexo, pronto para ir no pedido. */
export async function enviarAnexo(arquivo: File): Promise<AnexoProposta> {
  if (arquivo.size > ANEXO_MAX_BYTES) throw new Error(`passa de ${ANEXO_MAX_BYTES / 1024 / 1024} MB. Reduza o tamanho e tente de novo.`);
  const corpo = new FormData();
  corpo.append("arquivo", arquivo);
  const res = await fetch("/api/proposta-ia/anexos", { method: "POST", body: corpo });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error ?? "Falha ao enviar o anexo.");
  return d.anexo as AnexoProposta;
}

/** Lê a proposta do histórico. */
export async function buscarProposta(id: string): Promise<Proposta> {
  const res = await fetch(`/api/propostas/${id}`, { cache: "no-store" });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.proposta) throw new Error(d.error ?? "Proposta não encontrada.");
  return d.proposta as Proposta;
}

/**
 * "Está bom assim": gera o .docx pelo mesmo caminho de todas as propostas
 * (/api/gerar), que baixa o arquivo, marca a proposta como gerada no
 * histórico e devolve o valor ao CRM quando ela nasceu de uma negociação.
 */
export async function gerarPropostaFinal(proposta: Proposta): Promise<void> {
  const formData = montarFormData(proposta.dados as unknown as DadosPropostaIa);
  const res = await fetch("/api/gerar", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ serviceKey: SERVICO_IA, formData, propostaId: proposta.id }),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error ?? "Falha ao gerar o documento.");
  }
  const blob = await res.blob();
  const disp = res.headers.get("Content-Disposition") ?? "";
  const m = disp.match(/filename="?([^"]+)"?/);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = m ? decodeURIComponent(m[1]) : `${proposta.referencia || "proposta"}.docx`;
  a.click();
  URL.revokeObjectURL(url);
}

export const urlPrevia = (id: string) => `/api/proposta-ia/${id}/previa`;
