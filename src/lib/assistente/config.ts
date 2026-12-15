/**
 * O assistente da plataforma: um chat que responde perguntas sobre o que está
 * dentro dela (tarefas, expediente, CRM, propostas, aprovações, equipe,
 * fornecedores, preços) e sobre como usar cada parte. Não grava nada sozinho:
 * a única ação, criar tarefa, vira um cartão que a pessoa confirma na tela.
 *
 * Fica DORMENTE até existir a chave da API da Anthropic no ambiente
 * (`ANTHROPIC_API_KEY`): sem ela o botão nem aparece. A chave mora só no
 * servidor — o repositório é público e o navegador nunca a vê.
 */

/** Sonnet, por escolha do dono (14/12/2026): perguntas sobre os dados da plataforma não pedem o modelo mais caro. */
export const MODELO = "claude-sonnet-5-5";

/**
 * Esforço `low`: o ponto de partida recomendado para chat e busca neste modelo.
 * A resposta começa antes e gasta menos; as consultas vêm das ferramentas, não
 * de raciocínio longo. Subir para `medium` se as respostas saírem rasas.
 */
export const ESFORCO = "low" as const;

/** Teto de cada resposta do modelo. O raciocínio conta dentro dele, mesmo quando não é mostrado. */
export const MAX_TOKENS = 16000;

/** Rodadas de consulta por pergunta. Acima disso a pergunta está mal resolvida, e cada rodada custa. */
export const MAX_RODADAS = 6;

/** Perguntas por pessoa, por hora — os créditos do mês são de todos. */
export const LIMITE_POR_HORA = 30;

/** O que a conversa manda de volta a cada pergunta: as últimas mensagens, até este tamanho. */
export const MAX_MENSAGENS = 24;
export const MAX_CARACTERES_MENSAGEM = 4000;

/**
 * Preços por milhão de tokens (US$), para a ESTIMATIVA de gasto mostrada ao
 * administrador. A conta de verdade é a do Console da Anthropic; se o preço do
 * modelo mudar, é aqui que se corrige a estimativa.
 */
export const PRECO_POR_MILHAO = { entrada: 2, saida: 10, cacheLeitura: 0.1, cacheEscrita: 2.5 } as const;

export interface UsoDeTokens {
  entrada: number;
  saida: number;
  cacheLeitura: number;
  cacheEscrita: number;
}

export function custoEstimadoUsd(u: UsoDeTokens): number {
  return (
    (u.entrada * PRECO_POR_MILHAO.entrada +
      u.saida * PRECO_POR_MILHAO.saida +
      u.cacheLeitura * PRECO_POR_MILHAO.cacheLeitura +
      u.cacheEscrita * PRECO_POR_MILHAO.cacheEscrita) /
    1_000_000
  );
}

/** Há credencial da API no ambiente do servidor. */
export function assistenteHabilitado(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}
