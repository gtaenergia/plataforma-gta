/**
 * Os arquivos aceitos como anexo da proposta com IA: os que o modelo lê
 * direto (PDF como documento, imagens). Planilha e .docx ficam de fora — o
 * modelo não os lê como anexo; o conteúdo útil deles cabe na descrição.
 */

export type TipoAnexo = "pdf" | "imagem";

export const TIPOS_ACEITOS: Record<string, { tipo: TipoAnexo; extensoes: string[] }> = {
  "application/pdf": { tipo: "pdf", extensoes: [".pdf"] },
  "image/jpeg": { tipo: "imagem", extensoes: [".jpg", ".jpeg"] },
  "image/png": { tipo: "imagem", extensoes: [".png"] },
  "image/webp": { tipo: "imagem", extensoes: [".webp"] },
  "image/gif": { tipo: "imagem", extensoes: [".gif"] },
};

/** Para o `accept` do campo de arquivo. */
export const ACCEPT = Object.entries(TIPOS_ACEITOS)
  .flatMap(([mime, t]) => [mime, ...t.extensoes])
  .join(",");

/**
 * Confere a extensão e a assinatura do arquivo (os primeiros bytes) contra o
 * tipo declarado, que vem do navegador e não é prova de nada.
 */
export function tipoDoArquivo(mediaType: string, nome: string, buf: Uint8Array): TipoAnexo | null {
  const aceito = TIPOS_ACEITOS[mediaType];
  if (!aceito) return null;
  const i = nome.lastIndexOf(".");
  const ext = i >= 0 ? nome.slice(i).toLowerCase() : "";
  if (!aceito.extensoes.includes(ext)) return null;
  const comeca = (sig: number[], desde = 0) => sig.every((v, k) => buf[desde + k] === v);
  const assinaturaOk =
    mediaType === "application/pdf"
      ? comeca([0x25, 0x50, 0x44, 0x46]) // %PDF
      : mediaType === "image/jpeg"
        ? comeca([0xff, 0xd8, 0xff])
        : mediaType === "image/png"
          ? comeca([0x89, 0x50, 0x4e, 0x47])
          : mediaType === "image/webp"
            ? comeca([0x52, 0x49, 0x46, 0x46]) && comeca([0x57, 0x45, 0x42, 0x50], 8) // RIFF....WEBP
            : comeca([0x47, 0x49, 0x46, 0x38]); // GIF8
  return assinaturaOk ? aceito.tipo : null;
}
