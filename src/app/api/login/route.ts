import { NextResponse } from "next/server";
import { z } from "zod";
import { cookies } from "next/headers";
import {
  APARELHO_COOKIE,
  APARELHO_MAX_SECONDS,
  REMEMBER_MAX_SECONDS,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  emitirAparelho,
  lerAparelho,
  signSession,
} from "@/lib/auth";
import { validateCredentials } from "@/lib/users/authenticate";
import { SENHA_MAX } from "@/lib/users/types";
import { contagensDoLogin, reservarTentativa } from "@/lib/login/freio";
import { ipDaRequisicao } from "@/lib/login/limite";

export const runtime = "nodejs";

/**
 * Só texto, e com teto. Um objeto no lugar do e-mail derrubava a rota (500), e
 * uma senha de 4 MB chegava inteira ao hash — processamento de graça para quem
 * quisesse ocupar o servidor sem ter conta.
 */
const corpoSchema = z.object({
  email: z.string().max(254),
  password: z.string().max(SENHA_MAX),
  /** "Continuar conectado": sessão de 30 dias em vez de 12h. */
  lembrar: z.boolean().optional().catch(false),
});

export async function POST(req: Request) {
  const parsed = corpoSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  const { email, password, lembrar } = parsed.data;

  // O freio vem ANTES de validar: negar sem gastar o scrypt é o que impede que
  // a própria defesa vire o custo do ataque.
  const aparelho = await lerAparelho((await cookies()).get(APARELHO_COOKIE)?.value, email);
  const freio = await reservarTentativa(contagensDoLogin({ email, ip: ipDaRequisicao(req.headers), aparelho }));
  if (!freio.liberado) {
    // Mesma resposta para e-mail que existe e que não existe — o 429 não pode
    // virar um oráculo de quem tem conta.
    return NextResponse.json(
      { error: `Muitas tentativas. Tente novamente em ${freio.espera} segundo(s).` },
      { status: 429, headers: { "Retry-After": String(freio.espera) } },
    );
  }

  const user = await validateCredentials(email, password);
  if (!user) return NextResponse.json({ error: "E-mail ou senha inválidos." }, { status: 401 });
  await freio.acertou();

  // Troca de senha pendente nunca vira sessão longa: o vínculo com a senha
  // atual (provisória) morre assim que ela for trocada, de qualquer forma.
  const manterConectado = Boolean(lembrar) && !user.mustChangePassword;

  const token = await signSession(
    { email: user.email, name: user.name, passwordHash: user.passwordHash },
    { lembrar: manterConectado },
  );
  const res = NextResponse.json({ ok: true, mustChangePassword: user.mustChangePassword });
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: manterConectado ? REMEMBER_MAX_SECONDS : SESSION_TTL_SECONDS,
  });
  if (!aparelho) {
    res.cookies.set(APARELHO_COOKIE, await emitirAparelho(user.email), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      // Só o login precisa dele.
      path: "/api/login",
      maxAge: APARELHO_MAX_SECONDS,
    });
  }
  return res;
}
