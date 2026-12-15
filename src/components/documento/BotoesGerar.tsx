"use client";

import type { FormatoDocumento } from "@/lib/documento/entregar";

/**
 * "Gerar .docx" e "Gerar PDF", lado a lado, para a linha de ações dos
 * configuradores. Os dois passam pelo mesmo caminho (salvar e /api/gerar); o
 * PDF sai pela janela de impressão do navegador.
 */
export function BotoesGerar({
  gerando,
  onGerar,
  disabled = false,
  title,
}: {
  /** O formato sendo gerado agora, ou null. */
  gerando: FormatoDocumento | null;
  onGerar: (formato: FormatoDocumento) => void;
  disabled?: boolean;
  title?: string;
}) {
  const bloqueado = gerando !== null || disabled;
  return (
    <>
      <button type="button" className="btn-primary" onClick={() => onGerar("docx")} disabled={bloqueado} title={title}>
        {gerando === "docx" ? "Gerando…" : "Gerar .docx"}
      </button>
      <button type="button" className="btn-secondary" onClick={() => onGerar("pdf")} disabled={bloqueado} title={title}>
        {gerando === "pdf" ? "Gerando…" : "Gerar PDF"}
      </button>
    </>
  );
}
