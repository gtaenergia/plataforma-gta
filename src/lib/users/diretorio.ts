import { resolvedorDeNomes, separarEquipe, type PessoaNome } from "./nomes";
import { users } from "./store";

/** Os ativos e quem saiu (desativados e excluídos), lidos do cadastro. */
export async function equipeComDesativados(): Promise<{ usuarios: PessoaNome[]; desativados: PessoaNome[] }> {
  const store = await users();
  const [todos, removidos] = await Promise.all([store.list(), store.listRemovidos()]);
  return separarEquipe(todos, removidos);
}

/** E-mail → nome no servidor, com "(Desativado)" para quem saiu (ver `resolvedorDeNomes`). */
export async function nomesDaEquipe(): Promise<(email: string) => string | undefined> {
  return resolvedorDeNomes(await equipeComDesativados());
}
