/**
 * Anexos das tarefas (puro, sem I/O: vale no navegador e no servidor).
 *
 * Plantas, fotos de campo, ART, laudos e protocolos da concessionária ficavam
 * no WhatsApp ou em pastas soltas, longe da tarefa (pedido do dono,
 * 15/12/2026). Os tipos aceitos e a conferência pelo conteúdo são os mesmos
 * de Documentos.
 */

export { EXTENSOES_ACEITAS, TIPOS_ACEITOS_LEGIVEL, conferirArquivo, contentTypeDe, nomeDoArquivo } from "@/lib/documentos/arquivos";

export interface AnexoTarefa {
  id: string;
  tarefaId: string;
  /** O nome com que o arquivo é baixado, com a extensão conferida. */
  nome: string;
  /** Em bytes. */
  tamanho: number;
  enviadoPor: string;
  /** O nome de quem enviou, na hora do envio (a tela prefere o nome atual, com "(Desativado)" para quem saiu). */
  enviadoPorNome: string;
  enviadoEm: string;
}

/**
 * 4 MB por arquivo: a hospedagem recusa pedidos acima de 4,5 MB, e a recusa
 * dela chega sem mensagem que a pessoa entenda. Fotos maiores são reduzidas no
 * navegador antes do envio (ver `prepararParaEnvio`).
 */
export const TAMANHO_MAXIMO_ANEXO = 4 * 1024 * 1024;

/** Teto por tarefa: o espaço de arquivos da plataforma é de 1 GB para tudo. */
export const MAX_ANEXOS_POR_TAREFA = 40;

/** Foto: aparece em miniatura na tarefa. */
export const ehImagem = (nome: string) => /\.(png|jpe?g)$/i.test(nome);

/** Abre no próprio navegador (o resto é baixado). */
export const abreNoNavegador = (nome: string) => /\.(pdf|png|jpe?g)$/i.test(nome);

/**
 * Quem pode excluir: quem enviou ou um administrador. A tarefa é aberta a
 * todos, mas o arquivo de outra pessoa (a ART assinada, a planta do cliente)
 * não deve sumir por engano de quem só estava olhando.
 */
export function podeExcluirAnexo(anexo: Pick<AnexoTarefa, "enviadoPor">, quem: { email: string; admin: boolean }): boolean {
  return quem.admin || anexo.enviadoPor.trim().toLowerCase() === quem.email.trim().toLowerCase();
}

/** "1,2 MB", "340 KB". */
export function tamanhoLegivel(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("pt-BR")} KB`;
}
