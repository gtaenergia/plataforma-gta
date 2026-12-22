import { NextResponse } from "next/server";
import { getCurrentUser, reemitirSessao } from "@/lib/session";
import { encerrarSessoesDe } from "@/lib/users/sessoes";

export const runtime = "nodejs";

/** "Sair de todos os aparelhos": derruba todas as sessões da pessoa e mantém só a deste aparelho. */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  const atualizado = await encerrarSessoesDe(me, me, req);
  if (!atualizado) return NextResponse.json({ error: "Usuário não encontrado." }, { status: 404 });

  const res = NextResponse.json({ ok: true });
  await reemitirSessao(res, atualizado);
  return res;
}
