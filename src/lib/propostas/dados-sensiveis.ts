import type { Proposta } from "./types";

/**
 * O que `proposta.dados` guarda de custo, imposto e margem, e quem recebe.
 *
 * Fica num arquivo só porque a mesma lista serve à ida (o que a API retira) e
 * à volta (o que o salvamento repõe): se as duas discordarem, ou o custo vaza,
 * ou ele se perde no primeiro "Salvar proposta" de quem não o recebeu.
 */

/**
 * Só saem da API para quem tem `financeiro.ver`.
 *
 * - `equipeGta` e `equipeOrcamento` (todos os configuradores): quem da GTA
 *   trabalha e por quantas horas. O R$/h não é gravado, mas nos serviços de
 *   Fator K ele sai da conta: (preço ÷ fator − custo digitado) ÷ horas.
 * - `imposto` e `margem` (Mão de obra): as taxas do preço. Com elas e o valor
 *   final, chega-se ao custo por hora das funções.
 *
 * Nenhum configurador usa estas chaves para calcular o preço de quem não tem a
 * permissão: o bloco da equipe não existe para essa pessoa, e a sugestão de
 * preço da Mão de obra também não.
 */
export const CHAVES_SENSIVEIS = ["equipeGta", "equipeOrcamento", "imposto", "margem"] as const;

/**
 * Também são custo ou fator, mas seguem abertas: são campos que a própria
 * pessoa digita, com ou sem a permissão, e a tela precisa deles para mostrar o
 * preço. Retirá-las muda o que o configurador faz, e isso é decisão de quem
 * define a precificação. Valem o mesmo o valor do kit (Solar) e o unitário das
 * listas de materiais, que vem do catálogo de preços, aberto a todos. O teste
 * cobra que toda chave nova desse tipo entre numa das duas listas.
 */
export const CUSTOS_QUE_A_TELA_USA = [
  "custoUnitario", // QGBT
  "custoMateriais", "custoMaoObra", "custoProjetoOutros", // Execução de subestação
  "custoProjeto", "custoExecucao", "custoRows", // Rede MT (e, no Projeto BT, o custo da obra do cliente)
  "custoLogistico", // SPDA
  "fator", // Solar
] as const;

type Dados = Record<string, unknown>;

function semSensiveis(dados: Dados): Dados {
  const limpos = { ...dados };
  for (const chave of CHAVES_SENSIVEIS) delete limpos[chave];
  return limpos;
}

/**
 * A proposta como sai da API.
 *
 * `verFinanceiro` é obrigatório pelo mesmo motivo de `redigirOrcamento`: um
 * valor padrão deixaria a próxima rota vazar por esquecimento.
 */
export function redigirProposta(proposta: Proposta, verFinanceiro: boolean): Proposta {
  if (verFinanceiro) return proposta;
  return {
    ...proposta,
    dados: semSensiveis(proposta.dados ?? {}),
    ...(proposta.formGerado ? { formGerado: semSensiveis(proposta.formGerado) } : {}),
  };
}

/**
 * Os dados que quem não tem `financeiro.ver` salva, com as chaves sensíveis
 * como estavam. Vale o guardado, sempre: a tela dessa pessoa manda essas
 * chaves em branco (não as recebeu), e o branco apagaria o custo.
 */
export function manterSensiveis(novos: Dados, guardados: Dados | undefined): Dados {
  const dados = semSensiveis(novos);
  for (const chave of CHAVES_SENSIVEIS) {
    if (guardados?.[chave] !== undefined) dados[chave] = guardados[chave];
  }
  return dados;
}

/** A proposta na lista: de `dados`, só o que dá nome ao serviço (`rotuloDoServico`). */
export function propostaDaLista(proposta: Proposta): Proposta {
  const { formGerado: _form, dados, ...resto } = proposta;
  void _form;
  const { servicoOutro, tipoServico } = dados ?? {};
  return {
    ...resto,
    dados: {
      ...(servicoOutro !== undefined ? { servicoOutro } : {}),
      ...(tipoServico !== undefined ? { tipoServico } : {}),
    },
  };
}
