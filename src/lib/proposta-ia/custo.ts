import type { UsoDeTokens } from "@/lib/assistente/config";
import { PRECO_POR_MILHAO } from "./config";

/** Estimativa em US$ do que os tokens custaram, pela tabela de `config.ts`. */
export function custoEstimadoUsd(u: UsoDeTokens): number {
  return (
    (u.entrada * PRECO_POR_MILHAO.entrada +
      u.saida * PRECO_POR_MILHAO.saida +
      u.cacheLeitura * PRECO_POR_MILHAO.cacheLeitura +
      u.cacheEscrita * PRECO_POR_MILHAO.cacheEscrita) /
    1_000_000
  );
}
