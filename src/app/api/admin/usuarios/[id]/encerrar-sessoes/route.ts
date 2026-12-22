import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { encerrarSessoesDe } from "@/lib/users/sessoes";
import { users } from "@/lib/users/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Admin encerra as sessões de outra pessoa em todos os aparelhos; a senha dela continua a mesma. */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (me.role !== "admin") return NextResponse.json({ error: "Acesso restrito a administradores." }, { status: 403 });

  const { id } = await ctx.params;
  // Por aqui o administrador derrubaria também a sessão em uso.
  if (me.id === id) {
    return NextResponse.json({ error: "Para a própria conta, use Sair de todos os aparelhos, em Minha conta." }, { status: 400 });
  }

  const alvo = await (await users()).getById(id);
  if (!alvo) return NextResponse.json({ error: "Usuário não encontrado." }, { status: 404 });

  await encerrarSessoesDe(alvo, me, req);
  return NextResponse.json({ ok: true });
}
