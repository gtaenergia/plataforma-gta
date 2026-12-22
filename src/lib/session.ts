import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextResponse } from "next/server";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, maxAgeRestante, passwordFingerprint, signSession, verifySession, type SessionPayload } from "./auth";
import { users } from "./users/store";
import type { User } from "./users/types";
import { temPermissao } from "./rbac/resolve";
import type { PermissaoKey } from "./rbac/permissoes";

/** Payload da sessão a partir do cookie (edge/node). */
export async function getSessionUser(): Promise<SessionPayload | null> {
  const store = await cookies();
  return verifySession(store.get(SESSION_COOKIE)?.value);
}

/**
 * Dono da sessão, carregado do banco (fonte da verdade: papel, ativo,
 * troca-de-senha-obrigatória). Retorna null se a sessão for inválida ou o
 * usuário não existir/estiver inativo.
 *
 * Inclui quem ainda precisa trocar a senha provisória. Só usam isto as páginas
 * (que redirecionam para /trocar-senha) e a própria troca; todo o resto usa
 * `getCurrentUser`.
 */
export const usuarioDaSessao = cache(async function usuarioDaSessao(): Promise<User | null> {
  const session = await getSessionUser();
  if (!session) return null;
  const store = await users();
  const u = await store.getByEmail(session.email);
  if (!u || !u.active) return null;
  // A senha mudou desde que a sessão foi emitida? Então ela não vale mais.
  // O middleware (Edge, sem banco) não consegue checar isso — é aqui que a
  // revogação de fato acontece, em toda página e rota protegida.
  if (session.pv !== (await passwordFingerprint(u.passwordHash))) return null;
  // Mesma coisa com "Sair de todos os aparelhos", que aumenta a versão.
  if (session.sv !== (u.sessaoVersao ?? 0)) return null;
  return u;
});

/**
 * Sessão nova para o aparelho em uso, com o MESMO teto da atual. Trocar a senha
 * e sair de todos os aparelhos derrubam todas as sessões, inclusive a de quem
 * pediu; as outras continuam encerradas.
 */
export async function reemitirSessao(res: NextResponse, user: User): Promise<void> {
  const atual = await getSessionUser();
  res.cookies.set(SESSION_COOKIE, await signSession(user, { mx: atual?.mx }), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: atual ? maxAgeRestante(atual) : SESSION_TTL_SECONDS,
  });
}

/**
 * Usuário atual, para qualquer rota ou componente que mostre ou mude dados.
 *
 * Com a senha provisória, é como se não houvesse sessão. Antes, só as páginas
 * exigiam a troca: a API respondia normalmente, e quem tivesse visto a senha
 * provisória (ela passa por mensagem) usava a conta sem o dono perceber.
 */
export async function getCurrentUser(): Promise<User | null> {
  const u = await usuarioDaSessao();
  return u && !u.mustChangePassword ? u : null;
}
// `cache`: uma consulta por requisição. A página chama `requirePageUser()` e o
// cabeçalho (componente de servidor) pergunta de novo para saber se mostra o
// Financeiro — sem o cache, seria uma ida ao banco a mais em toda página.

interface RequireOptions {
  requireAdmin?: boolean;
  /** Permite acesso mesmo com troca de senha pendente (ex.: a própria tela de troca). */
  allowMustChange?: boolean;
}

/**
 * Usado no topo de páginas protegidas. Redireciona:
 * - sem sessão/usuário -> /login
 * - troca de senha pendente -> /trocar-senha
 * - sem permissão de admin -> /
 */
export async function requirePageUser(opts: RequireOptions = {}): Promise<User> {
  const user = await usuarioDaSessao();
  if (!user) redirect("/login");
  if (!opts.allowMustChange && user.mustChangePassword) redirect("/trocar-senha");
  if (opts.requireAdmin && user.role !== "admin") redirect("/");
  return user;
}

/**
 * Igual a requirePageUser, mas exige uma permissão específica (via cargo).
 * Sem a permissão, redireciona para a home. Admins passam sempre (super-usuário).
 */
export async function requirePagePermissao(chave: PermissaoKey): Promise<User> {
  const user = await usuarioDaSessao();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect("/trocar-senha");
  if (!(await temPermissao(user, chave))) redirect("/");
  return user;
}
