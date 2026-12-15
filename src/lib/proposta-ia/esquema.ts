import { z } from "zod";
import type { Rascunho } from "./estado";

/**
 * O formato da resposta do modelo (saída estruturada): um recado curto para
 * quem está montando a proposta e o texto da proposta em si.
 *
 * O esquema enviado à API é deliberadamente simples (sem mínimos nem máximos,
 * que a saída estruturada não garante); as regras de verdade são conferidas
 * aqui depois, em `validarRascunho`.
 */
export const respostaSchema = z.object({
  mensagem: z.string(),
  proposta: z.object({
    titulo: z.string(),
    objeto: z.string(),
    itens: z.array(z.object({ descricao: z.string(), valor: z.number(), condicao: z.string() })),
    observacoes: z.array(z.string()),
    prazoExecucao: z.string(),
  }),
});
export type RespostaDoModelo = z.infer<typeof respostaSchema>;

/**
 * Menções que não podem aparecer no documento: a proposta sai como trabalho
 * da equipe da GTA, sem nenhum sinal de como foi redigida. Conferido no texto
 * que vai para o .docx, nunca no recado para a pessoa.
 */
const PROIBIDOS: { rotulo: string; re: RegExp }[] = [
  { rotulo: "inteligência artificial", re: /intelig[eê]ncia\s+artificial/i },
  { rotulo: "IA", re: /(^|[^\p{L}])I\.?A\.?(?=$|[^\p{L}])/u },
  { rotulo: "nome de modelo ou empresa de IA", re: /\b(claude|anthropic|openai|chat\s?gpt|gpt-?\d|gemini|copilot|llm)\b/i },
  { rotulo: "modelo de linguagem", re: /modelo\s+de\s+linguagem/i },
  { rotulo: "geração automática", re: /(gerad[ao]|redigid[ao]|elaborad[ao]|escrit[ao])\s+(automaticamente|por\s+(um\s+)?(assistente|rob[oô]|sistema|software|algoritmo))/i },
  { rotulo: "assistente virtual", re: /assistente\s+virtual/i },
  { rotulo: "marcador de preenchimento", re: /\[[^\]]{0,40}(preencher|inserir|informar|completar|a\s+definir)[^\]]{0,40}\]|\bX{3,}\b/i },
  { rotulo: "formatação markdown", re: /\*\*|__|^#{1,6}\s|```/m },
];

/** Todos os textos que vão para o documento. */
function textosDoDocumento(r: Rascunho): string[] {
  return [r.titulo, r.objeto, r.prazoExecucao, ...r.itens.flatMap((i) => [i.descricao, i.condicao]), ...r.observacoes];
}

/** O que, no texto do documento, não pode estar lá. Vazio = tudo certo. */
export function mencoesProibidas(r: Rascunho): string[] {
  const textos = textosDoDocumento(r);
  return PROIBIDOS.filter((p) => textos.some((t) => p.re.test(t))).map((p) => p.rotulo);
}

const limpar = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").trim();

/**
 * Normaliza e confere o texto que veio do modelo. Devolve o rascunho pronto
 * ou a lista de problemas (para pedir ao modelo que corrija).
 */
export function validarRascunho(p: RespostaDoModelo["proposta"]): { ok: true; rascunho: Rascunho } | { ok: false; problemas: string[] } {
  const rascunho: Rascunho = {
    titulo: limpar(p.titulo).replace(/\s+/g, " "),
    objeto: limpar(p.objeto),
    itens: p.itens
      .map((i) => ({
        descricao: limpar(i.descricao),
        valor: Number.isFinite(i.valor) && i.valor > 0 ? Math.round(i.valor * 100) / 100 : 0,
        condicao: limpar(i.condicao),
      }))
      .filter((i) => i.descricao),
    observacoes: p.observacoes.map(limpar).filter(Boolean),
    prazoExecucao: limpar(p.prazoExecucao),
  };

  const problemas: string[] = [];
  if (!rascunho.titulo) problemas.push("o título está vazio");
  if (!rascunho.objeto) problemas.push("o objeto está vazio");
  if (rascunho.itens.length === 0) problemas.push("não há nenhum item de escopo");
  if (rascunho.itens.length > 30) problemas.push("há itens demais (no máximo 30)");
  if (!rascunho.prazoExecucao) problemas.push("o prazo de execução está vazio");
  if (rascunho.itens.every((i) => i.valor <= 0)) problemas.push("nenhum item tem valor: o valor da proposta precisa estar em ao menos um item");
  const proibidas = mencoesProibidas(rascunho);
  if (proibidas.length) problemas.push(`o texto do documento contém o que não pode aparecer nele: ${proibidas.join(", ")}`);

  return problemas.length ? { ok: false, problemas } : { ok: true, rascunho };
}
