import { imprimirDocx } from "./impressao";

/** Como a proposta sai da plataforma: o .docx baixado ou o PDF pela impressão. */
export type FormatoDocumento = "docx" | "pdf";

/** Aviso depois do PDF: a impressão já abriu, falta escolher o destino. */
export const MENSAGEM_PDF = "Documento gerado e registrado no histórico. Na janela de impressão, escolha “Salvar como PDF”.";

/** Nome do arquivo que o /api/gerar mandou (Content-Disposition), ou o padrão. */
export function nomeDoArquivo(res: Response, padrao: string): string {
  const disp = res.headers.get("Content-Disposition") ?? "";
  const m = disp.match(/filename="?([^"]+)"?/);
  if (!m) return padrao;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

/** Baixa um arquivo pelo navegador. */
export function baixarArquivo(arquivo: Blob, nome: string): void {
  const url = URL.createObjectURL(arquivo);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Entrega o .docx que o /api/gerar devolveu: baixa o arquivo ou abre a
 * impressão para salvar em PDF, com o mesmo nome (a referência da proposta).
 */
export async function entregarDocumento(res: Response, formato: FormatoDocumento, padrao: string): Promise<void> {
  const arquivo = await res.blob();
  const nome = nomeDoArquivo(res, padrao);
  if (formato === "pdf") await imprimirDocx(arquivo, nome.replace(/\.docx$/i, ""));
  else baixarArquivo(arquivo, nome);
}
