import { z } from "zod";
import type { CondPag } from "@/lib/condicoes-pagamento";
import type { Figura } from "../figuras";
import type { Rascunho } from "../estado";

/**
 * A Proposta com IA em forma de CONVERSA (pedido do dono, 16/12/2026).
 *
 * A pessoa escreve o que quer; a plataforma pergunta o que falta, oferece o
 * configurador do serviço quando ele existe, redige o documento, põe fotos e
 * gráficos, pergunta se pode enviar e manda para Aprovações. A conversa é
 * COMPARTILHADA: qualquer pessoa da equipe abre, lê o histórico inteiro e
 * continua — inclusive depois de enviada (cada envio novo vira uma revisão).
 *
 * Este arquivo é puro (tela e servidor): nada de rede, disco ou banco.
 */

// ------------------------------------------------------------------ dados da proposta

/**
 * O que a conversa já sabe da proposta. Tudo opcional: os dados chegam aos
 * poucos, e o que falta é perguntado (ver `faltando` em regras.ts).
 *
 * O VALOR só entra quando a pessoa o diz. A plataforma nunca sugere preço.
 */
export interface DadosDaProposta {
  clienteNome?: string;
  cidadeUf?: string;
  localAtividade?: string;
  /** O tipo do catálogo (ou um nome livre, para serviço fora dele). */
  tipoServico?: string;
  engenheiroResponsavel?: string;
  /** R$, dito pela pessoa. */
  valorTotal?: number;
  cond?: CondPag;
  prazoExecucao?: string;
  validadeDias?: number;
  /** aaaa-mm-dd. */
  dataEmissao?: string;
  /** Elo com o CRM, quando a proposta nasceu de um pedido de lá. */
  negociacaoId?: string;
}

/** Como o configurador entrou na conversa. */
export interface SituacaoDoConfigurador {
  chave: string;
  situacao: "oferecido" | "aceito" | "recusado";
  /** A proposta do configurador, depois que a pessoa aceitou. */
  propostaId?: string;
}

/** O envio para Aprovações. A primeira vez é a Rev 00; cada nova revisão soma um. */
export interface EnvioDaProposta {
  orcamentoId: string;
  /** A referência congelada no primeiro envio: é o título da conversa daí em diante. */
  referencia: string;
  /** A última revisão enviada (0 = Rev 00). */
  revisao: number;
  /** A versão do documento que foi na última revisão. */
  versaoEnviada: number;
  enviadoEm: string;
  enviadoPor: string;
}

export interface EstadoDaConversa {
  dados: DadosDaProposta;
  /** O texto do documento (título, objeto, itens, observações, prazo). */
  documento?: Rascunho;
  figuras: Figura[];
  /** Sobe a cada mudança do documento ou das figuras: a tela recarrega a prévia. */
  versaoDocumento: number;
  configurador?: SituacaoDoConfigurador;
  envio?: EnvioDaProposta;
}

export const ESTADO_INICIAL: EstadoDaConversa = { dados: {}, figuras: [], versaoDocumento: 0 };

// ------------------------------------------------------------------ a conversa

export interface Conversa {
  id: string;
  /** Ano e número reservados ao abrir: a parte fixa da referência. */
  ano: number;
  seq: number;
  /** O que a tela mostra: a referência GTA quando cliente e serviço são conhecidos. */
  titulo: string;
  /** A proposta do histórico ligada a esta conversa (nasce no primeiro texto ou na ida ao configurador). */
  propostaId?: string;
  estado: EstadoDaConversa;
  criadoPor: string;
  criadoPorNome: string;
  criadoEm: string;
  atualizadoEm: string;
  /** Quem está conversando agora (a resposta está sendo escrita), e até quando vale a trava. */
  ocupadaPor?: string;
  ocupadaAte?: string;
}

/** Para listas: sem o estado inteiro. */
export interface ResumoDaConversa {
  id: string;
  titulo: string;
  cliente: string;
  servico: string;
  propostaId?: string;
  enviada: boolean;
  criadoPor: string;
  criadoPorNome: string;
  criadoEm: string;
  atualizadoEm: string;
  /** Quem vê a lista pode excluir esta conversa (quem abriu ou administrador). */
  podeExcluir?: boolean;
  /** A proposta foi para o configurador: o rascunho dele fica em Propostas se a conversa for excluída. */
  noConfigurador?: boolean;
}

/**
 * pessoa = alguém da equipe escreveu; plataforma = a resposta;
 * registro = um fato da conversa ("Ana abriu o configurador", "Enviada como Rev 01").
 */
export type PapelDaMensagem = "pessoa" | "plataforma" | "registro";

export interface MensagemDaConversa {
  id: string;
  /** Ordem de chegada (crescente): a tela pede "o que veio depois de N". */
  ordem: number;
  papel: PapelDaMensagem;
  autorEmail: string;
  autorNome: string;
  texto: string;
  anexos: string[];
  cartoes: string[];
  /** A versão do documento depois desta mensagem, quando ela o mudou. */
  documentoVersao?: number;
  criadoEm: string;
}

// ------------------------------------------------------------------ cartões

/**
 * Toda ação com efeito passa por um cartão que a pessoa confirma: ir ao
 * configurador, enviar para Aprovações, mandar uma revisão nova, abrir a
 * conversa de outra proposta. O cartão NASCE NO SERVIDOR (uma ferramenta do
 * modelo o cria) e fica guardado; o clique manda só o id dele e quem clica
 * age com a própria permissão.
 */
export type TipoDeCartao = "configurador" | "enviar" | "nova_revisao" | "ir_para_conversa";

export interface CartaoDaConversa {
  id: string;
  conversaId: string;
  tipo: TipoDeCartao;
  titulo: string;
  linhas: string[];
  botaoConfirmar: string;
  botaoCancelar: string;
  situacao: "pendente" | "confirmado" | "cancelado";
  resolvidoPor?: string;
  resolvidoPorNome?: string;
  resolvidoEm?: string;
  /** O que aconteceu depois do clique ("Enviada como Rev 01"). */
  resultado?: string;
  /** Para onde a tela vai depois da confirmação. */
  destino?: string;
  /** Último erro ao confirmar (o cartão volta a pendente para tentar de novo). */
  erro?: string;
  /** Só do servidor: o que a ação precisa (campos do configurador, referência alvo, impressão digital do conteúdo a enviar). Nunca vai à tela. */
  dados: Record<string, unknown>;
  criadoEm: string;
}

export type CartaoPublico = Omit<CartaoDaConversa, "dados">;
export const cartaoPublico = ({ dados: _dados, ...resto }: CartaoDaConversa): CartaoPublico => {
  void _dados;
  return resto;
};

// ------------------------------------------------------------------ anexos

/** Como a plataforma lê o arquivo (ver lib/arquivos/leitura.ts). */
export type LeituraDoAnexo = "pdf" | "imagem" | "texto" | "sem_leitura";

export interface AnexoDaConversa {
  id: string;
  conversaId: string;
  nome: string;
  tamanho: number;
  contentType: string;
  leitura: LeituraDoAnexo;
  /** "Planilha com 3 abas…", ou o motivo de não ler. */
  descricao: string;
  /** image/png etc., quando é imagem. */
  mediaType?: string;
  enviadoPor: string;
  enviadoPorNome: string;
  enviadoEm: string;
}

/** O registro completo, só do servidor: onde o arquivo está e o que já foi lido dele. */
export interface AnexoGuardado extends AnexoDaConversa {
  url: string;
  blob: boolean;
  /** O texto extraído (planilha, Word, zip…), quando `leitura` é "texto". */
  texto?: string;
  /** Cópia na Files API da Anthropic (PDF e imagem). Refeita a partir do original quando some. */
  fileId?: string;
  /** Proposta antiga (do formulário): o arquivo só existe na Files API, sem cópia na plataforma. */
  semOriginal?: boolean;
}

export const anexoPublico = (a: AnexoGuardado): AnexoDaConversa => ({
  id: a.id,
  conversaId: a.conversaId,
  nome: a.nome,
  tamanho: a.tamanho,
  contentType: a.contentType,
  leitura: a.leitura,
  descricao: a.descricao,
  ...(a.mediaType ? { mediaType: a.mediaType } : {}),
  enviadoPor: a.enviadoPor,
  enviadoPorNome: a.enviadoPorNome,
  enviadoEm: a.enviadoEm,
});

// ------------------------------------------------------------------ limites

/** 25 MB por arquivo (decisão do dono, 16/12/2026). O espaço de arquivos é de 1 GB para a plataforma inteira. */
export const MAX_BYTES_ANEXO = 25 * 1024 * 1024;
/** Acima disto o arquivo sobe direto do navegador para o armazenamento (o corpo de uma função da Vercel para em ~4,5 MB). */
export const MAX_BYTES_ENVIO_DIRETO_PELA_ROTA = 4 * 1024 * 1024;
export const MAX_ANEXOS_POR_CONVERSA = 60;
export const MAX_ANEXOS_POR_MENSAGEM = 10;
export const MAX_CARACTERES_MENSAGEM = 8000;

/** O que a tela manda ao enviar uma mensagem. */
export const novaMensagemSchema = z.object({
  texto: z.string().trim().max(MAX_CARACTERES_MENSAGEM, `A mensagem passa de ${MAX_CARACTERES_MENSAGEM} caracteres.`),
  anexos: z.array(z.string().uuid()).max(MAX_ANEXOS_POR_MENSAGEM).default([]),
});
