import { z } from "zod";

/**
 * Os manuais da plataforma, para baixar em Ajuda: tutoriais em PDF que explicam
 * como usar cada parte (o do Expediente, o do orçamento solar…).
 *
 * Os arquivos NÃO ficam no repositório — ele é público, e os manuais são de uso
 * interno. Um administrador os envia pela própria tela de Ajuda, e eles ficam no
 * banco, atrás do login: assim um manual novo, ou uma versão atualizada, entra
 * sem publicar nada e sem nova implantação.
 */

/** O que a lista mostra — sem o conteúdo do arquivo. */
export interface Manual {
  id: string;
  titulo: string;
  descricao: string;
  /** O nome com que o arquivo é baixado, com a extensão. */
  nomeArquivo: string;
  /** Tamanho do PDF, em bytes. */
  tamanho: number;
  enviadoPor: string;
  enviadoPorNome: string;
  criadoEm: string;
  /** Quando o título, a descrição ou o arquivo mudou pela última vez. */
  atualizadoEm: string;
}

/**
 * 4 MB: a plataforma de hospedagem recusa pedidos acima de 4,5 MB, e a recusa
 * dela chega sem mensagem que a pessoa entenda. Recusar antes, aqui, diz o motivo.
 */
export const TAMANHO_MAXIMO_MANUAL = 4 * 1024 * 1024;

export const dadosDoManualSchema = z.object({
  titulo: z.string().trim().min(1, "Informe o título").max(120),
  descricao: z.string().trim().max(300).default(""),
});

/** Todo PDF começa por "%PDF-": a extensão e o tipo informado pelo navegador não provam nada. */
export function ehPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
}

/**
 * O nome do arquivo baixado, a partir do nome enviado: sem caminho, sem os
 * caracteres que o Windows recusa, e sempre terminado em ".pdf".
 */
export function nomeDoArquivo(enviado: string, titulo: string): string {
  const base = (enviado.split(/[\\/]/).pop() ?? "").replace(/\.pdf$/i, "") || titulo;
  const limpo = base
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 150);
  return `${limpo || "Manual"}.pdf`;
}

/** "1,1 MB" / "480 kB". */
export function tamanhoLegivel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("pt-BR")} kB`;
}
