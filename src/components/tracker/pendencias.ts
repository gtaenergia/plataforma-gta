import { useEffect } from "react";

/**
 * Texto digitado no Expediente e ainda não gravado — a justificativa de horário,
 * a meta nova não incluída, o painel de alteração aberto.
 *
 * O `useAvisoNaoSalvo` protege a saída da PÁGINA. Trocar de aba, de dia, de
 * semana ou de pessoa não sai da página: desmonta o componente, e o texto ia
 * junto, sem aviso. Cada tela registra aqui a sua chave enquanto tem algo
 * digitado, e quem troca a vista pergunta antes.
 */
const pendentes = new Set<string>();

export function marcarEdicaoPendente(chave: string, tem: boolean): void {
  if (tem) pendentes.add(chave);
  else pendentes.delete(chave);
}

/** Registra a edição pendente enquanto o componente está na tela. */
export function useEdicaoPendente(chave: string, tem: boolean): void {
  useEffect(() => {
    marcarEdicaoPendente(chave, tem);
    return () => marcarEdicaoPendente(chave, false);
  }, [chave, tem]);
}

/** Pergunta antes de trocar a vista quando há texto não gravado. `true` = pode trocar. */
export function podeTrocarDeVista(): boolean {
  if (pendentes.size === 0) return true;
  if (!window.confirm("Há texto digitado e ainda não gravado nesta tela. Sair mesmo assim?")) return false;
  // Confirmado: o que estava pendente vai ser descartado com a troca.
  pendentes.clear();
  return true;
}
