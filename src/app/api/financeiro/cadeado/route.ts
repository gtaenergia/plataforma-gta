import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { passwordFingerprint } from "@/lib/auth";
import { requireApiFinanceiro } from "@/lib/financeiro/acesso";
import { auditarSemFalhar } from "@/lib/financeiro/auditoria";
import { CADEADO_COOKIE, emitirCadeado, opcoesCookie } from "@/lib/financeiro/cadeado";
import { registrarSenhaErrada } from "@/lib/financeiro/senha-errada";
import { contagensDaSenhaDaConta, reservarTentativa } from "@/lib/login/freio";
import { ipDaRequisicao } from "@/lib/login/limite";
import { verifyPassword } from "@/lib/users/password";

export const runtime = "nodejs";

const corpoSchema = z.object({ senha: z.string().min(1, "Digite sua senha.").max(200) });

/**
 * Abre o cadeado do Financeiro com a senha da conta.
 *
 * Mesmo freio do login (falhas dobram a espera, até 15 min), com contagem
 * PRÓPRIA — por conta e por IP. Na quinta senha errada seguida, todos que
 * têm acesso recebem um alerta: alguém com a sessão de um sócio na mão está
 * tentando adivinhar a senha dele.
 */
export async function POST(req: Request) {
  const auth = await requireApiFinanceiro(req, { cadeado: false });
  if ("error" in auth) return auth.error;
  const { me } = auth;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = corpoSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Digite sua senha." }, { status: 422 });

  const freio = await reservarTentativa(contagensDaSenhaDaConta({ email: me.email, ip: ipDaRequisicao(req.headers) }));
  if (!freio.liberado) {
    return NextResponse.json(
      { error: `Muitas tentativas erradas. Tente de novo em ${freio.espera} segundo(s).` },
      { status: 429, headers: { "Retry-After": String(freio.espera) } },
    );
  }

  if (!verifyPassword(parsed.data.senha, me.passwordHash)) {
    await registrarSenhaErrada(me, req, freio.falhas, "no Financeiro");
    return NextResponse.json({ error: "Senha incorreta." }, { status: 401 });
  }

  await freio.acertou();
  const agoraSeg = Math.floor(Date.now() / 1000);
  const token = { e: me.email, pv: await passwordFingerprint(me.passwordHash), ini: agoraSeg, ult: agoraSeg };
  (await cookies()).set(CADEADO_COOKIE, emitirCadeado(token), opcoesCookie(token, agoraSeg));
  await auditarSemFalhar(me, req, { acao: "cadeado.aberto", alvo: me.email, resumo: "Abriu o Financeiro com a senha", antes: undefined, depois: undefined });
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}

/** Fecha o cadeado agora (botão "Bloquear"). */
export async function DELETE(req: Request) {
  const auth = await requireApiFinanceiro(req, { cadeado: false });
  if ("error" in auth) return auth.error;
  (await cookies()).delete(CADEADO_COOKIE);
  await auditarSemFalhar(auth.me, req, { acao: "cadeado.fechado", alvo: auth.me.email, resumo: "Bloqueou o Financeiro", antes: undefined, depois: undefined });
  return NextResponse.json({ ok: true });
}
