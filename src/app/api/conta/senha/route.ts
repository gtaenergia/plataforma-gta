import { NextResponse } from "next/server";
import { getSessionUser, usuarioDaSessao } from "@/lib/session";
import { SESSION_COOKIE, SESSION_TTL_SECONDS, signSession } from "@/lib/auth";
import { users } from "@/lib/users/store";
import { changePasswordSchema } from "@/lib/users/types";
import { hashPassword, verifyPassword } from "@/lib/users/password";
import { auditarSemFalhar } from "@/lib/financeiro/auditoria";
import { registrarSenhaErrada } from "@/lib/financeiro/senha-errada";
import { contagensDaSenhaDaConta, reservarTentativa } from "@/lib/login/freio";
import { ipDaRequisicao } from "@/lib/login/limite";
import { desligarAvisosDe } from "@/lib/push/store";

export const runtime = "nodejs";

/**
 * Troca a senha do próprio usuário logado.
 * - Troca voluntária: exige a senha atual.
 * - Troca obrigatória (mustChangePassword): dispensa a senha atual (já entrou com ela).
 */
export async function POST(req: Request) {
  const me = await usuarioDaSessao();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }

  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Dados inválidos.", issues: parsed.error.flatten() },
      { status: 422 },
    );
  }

  const { senhaAtual, novaSenha } = parsed.data;

  if (!me.mustChangePassword) {
    if (!senhaAtual) return NextResponse.json({ error: "Senha atual incorreta." }, { status: 400 });
    // Mesmo freio (e mesma contagem) do cadeado do Financeiro. Sem ele, um
    // aparelho destravado ou uma sessão copiada testava senhas aqui sem limite
    // — e acertar dá a conta inteira e também abre o cadeado, que usa a mesma
    // senha.
    const freio = await reservarTentativa(contagensDaSenhaDaConta({ email: me.email, ip: ipDaRequisicao(req.headers) }));
    if (!freio.liberado) {
      return NextResponse.json(
        { error: `Muitas tentativas. Tente novamente em ${freio.espera} segundo(s).` },
        { status: 429, headers: { "Retry-After": String(freio.espera) } },
      );
    }
    if (!verifyPassword(senhaAtual, me.passwordHash)) {
      if (me.financeiro) await registrarSenhaErrada(me, req, freio.falhas, "na troca de senha");
      return NextResponse.json({ error: "Senha atual incorreta." }, { status: 400 });
    }
    await freio.acertou();
  }

  // "Trocar" pela mesma senha manteria valendo a provisória, que o
  // administrador conhece e que costuma ter passado por mensagem.
  if (verifyPassword(novaSenha, me.passwordHash)) {
    return NextResponse.json({ error: "A nova senha precisa ser diferente da atual." }, { status: 400 });
  }

  const store = await users();
  const atualizado = await store.setPassword(me.id, hashPassword(novaSenha), false);
  if (atualizado) await desligarAvisosDe(me.email);
  if (atualizado && me.financeiro) {
    await auditarSemFalhar(me, req, { acao: "senha.redefinida", alvo: me.email, resumo: "Trocou a própria senha", antes: undefined, depois: undefined });
  }

  // Trocar a senha invalida TODAS as sessões (a impressão da senha no token
  // deixa de bater) — inclusive esta. Reemitimos o cookie de quem acabou de
  // trocar, para não se deslogar sozinho; as outras sessões caem, que é o
  // comportamento desejado se a troca foi por suspeita de acesso indevido.
  const res = NextResponse.json({ ok: true });
  if (atualizado) {
    const sessao = await getSessionUser();
    const token = await signSession(
      { email: atualizado.email, name: atualizado.name, passwordHash: atualizado.passwordHash },
      // preserva o teto da sessão atual (não estende a validade na troca)
      { mx: sessao?.mx },
    );
    res.cookies.set(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: sessao ? Math.max(0, sessao.mx - Math.floor(Date.now() / 1000)) : SESSION_TTL_SECONDS,
    });
  }
  return res;
}
