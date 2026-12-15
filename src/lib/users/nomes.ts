/**
 * O nome que a tela mostra para um e-mail da equipe (puro, sem I/O: vale no
 * navegador e no servidor).
 *
 * As tarefas, metas e horas guardam o e-mail de quem fez. A lista que dava o
 * nome trazia só quem está ativo: quem era desativado ou excluído passava a
 * aparecer pelo e-mail. Agora a pessoa que saiu aparece como "Nome
 * (Desativado)" — decisão do dono, 15/12/2026, a mesma marca para as duas
 * saídas: para quem lê a tarefa, o que importa é que ela não está mais na
 * equipe.
 */

export interface PessoaNome {
  email: string;
  name: string;
}

/** O que `/api/usuarios` devolve além da lista de ativos. */
export interface DiretorioDeNomes {
  usuarios?: readonly PessoaNome[];
  /** Quem foi desativado ou excluído. Não entra em nenhum seletor. */
  desativados?: readonly PessoaNome[];
}

export const MARCA_DESATIVADO = "(Desativado)";

export const nomeDesativado = (nome: string) => `${nome} ${MARCA_DESATIVADO}`;

const chave = (email: string) => email.trim().toLowerCase();

/**
 * E-mail → nome. O ativo vale pelo nome; o desativado ou excluído, pelo nome
 * com "(Desativado)". E-mail desconhecido devolve `undefined`, para cada tela
 * manter a própria volta (o e-mail, um travessão). O ativo ganha do desativado
 * de mesmo e-mail: é a pessoa recadastrada depois de excluída.
 */
export function resolvedorDeNomes(d: DiretorioDeNomes): (email: string) => string | undefined {
  const mapa = new Map<string, string>();
  for (const p of d.desativados ?? []) if (p.email) mapa.set(chave(p.email), nomeDesativado(p.name || p.email));
  for (const p of d.usuarios ?? []) if (p.email) mapa.set(chave(p.email), p.name || p.email);
  return (email: string) => (email ? mapa.get(chave(email)) : undefined);
}

/**
 * Do cadastro inteiro (servidor): os ativos, e os que saíram — desativados e
 * excluídos. O excluído que voltou a ser cadastrado com o mesmo e-mail conta
 * só pelo cadastro novo.
 */
export function separarEquipe(
  todos: readonly { email: string; name: string; active: boolean }[],
  removidos: readonly PessoaNome[],
): { usuarios: PessoaNome[]; desativados: PessoaNome[] } {
  const cadastrados = new Set(todos.map((u) => chave(u.email)));
  const pessoa = (u: PessoaNome) => ({ email: u.email, name: u.name });
  return {
    usuarios: todos.filter((u) => u.active).map(pessoa),
    desativados: [
      ...todos.filter((u) => !u.active).map(pessoa),
      ...removidos.filter((r) => !cadastrados.has(chave(r.email))).map(pessoa),
    ],
  };
}
