/**
 * As conversas guardadas do assistente (puro, sem I/O: vale no navegador e no
 * servidor).
 *
 * Até 15/12/2026 a conversa vivia só na aba do navegador e sumia ao fechá-la
 * ou ao sair da conta. O dono pediu para ver as conversas anteriores: agora
 * cada conversa fica guardada na conta de quem a teve — só essa pessoa a vê,
 * reabre, continua ou exclui. Ficam as `MAX_CONVERSAS` mais recentes.
 */

/** Quantas conversas cada pessoa guarda; a mais antiga sai quando passa disso. */
export const MAX_CONVERSAS = 50;
/** Mensagens guardadas por conversa (as mais recentes). */
export const MAX_MENSAGENS_GUARDADAS = 200;
/** Tamanho de uma mensagem guardada — o mesmo teto que a conversa aceita no envio. */
export const MAX_TEXTO_GUARDADO = 24_000;
/** Tamanho do título na lista. */
export const MAX_TITULO = 80;

export type EstadoDoCartaoGuardado = "pendente" | "criada" | "cancelada";

export interface CartaoGuardado {
  tipo: "tarefa" | "contato" | "fornecedor";
  chave: string;
  titulo: string;
  linhas: { rotulo: string; valor: string }[];
  /** O corpo do `POST` (`/api/tarefas`, `/api/crm/contatos`, `/api/fornecedores`), para o botão de um cartão ainda pendente. */
  dados: Record<string, unknown>;
  estado: EstadoDoCartaoGuardado;
  /** Onde ver o que foi criado: a tarefa, o cliente do contato ou a lista de contatos (ver `LINK_DO_CARTAO`). */
  link?: string;
}

export interface MensagemGuardada {
  papel: "usuario" | "assistente";
  texto: string;
  cartoes?: CartaoGuardado[];
}

export interface ResumoDaConversa {
  id: string;
  titulo: string;
  /** Quantas mensagens a conversa tem. */
  mensagens: number;
  atualizadoEm: string;
}

export interface Conversa {
  id: string;
  titulo: string;
  mensagens: MensagemGuardada[];
  criadoEm: string;
  atualizadoEm: string;
}

/** O link que um cartão pode guardar: a página da tarefa, a do cliente do contato, a lista de contatos ou a de fornecedores — nada mais. */
export const LINK_DO_CARTAO = /^\/(?:tarefas\/[A-Za-z0-9_-]+|crm\/clientes\/[A-Za-z0-9_-]+|crm\/contatos|fornecedores)$/;

/** O título da conversa: a primeira pergunta, numa linha e encurtada. */
export function tituloDaConversa(mensagens: readonly Pick<MensagemGuardada, "papel" | "texto">[]): string {
  const primeira = mensagens.find((m) => m.papel === "usuario" && m.texto.trim())?.texto ?? "";
  const linha = primeira.replace(/\s+/g, " ").trim();
  if (!linha) return "Conversa sem título";
  return linha.length > MAX_TITULO ? `${linha.slice(0, MAX_TITULO - 1).trimEnd()}…` : linha;
}
