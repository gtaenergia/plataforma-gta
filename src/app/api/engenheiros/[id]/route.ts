import { NextResponse } from "next/server";
import { pareceId } from "@/lib/documentos/envio";
import { fichaSchema } from "@/lib/documentos/engenheiros";
import { getEngenheirosStore } from "@/lib/documentos/engenheiros-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const NAO_ENCONTRADO = "Engenheiro não encontrado.";

async function administrador(): Promise<{ erro: NextResponse } | { email: string }> {
  const me = await getCurrentUser();
  if (!me) return { erro: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) };
  if (me.role !== "admin") return { erro: NextResponse.json({ error: "Só administradores alteram as fichas dos engenheiros." }, { status: 403 }) };
  return { email: me.email };
}

/** Grava a ficha inteira (a tela manda todos os campos). Só administrador. */
export async function PATCH(req: Request, ctx: Ctx) {
  const me = await administrador();
  if ("erro" in me) return me.erro;
  const { id } = await ctx.params;
  if (!pareceId(id)) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  const dados = fichaSchema.safeParse(await req.json().catch(() => null));
  if (!dados.success) {
    return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const engenheiro = await getEngenheirosStore().update(id, dados.data, me.email);
  if (!engenheiro) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ engenheiro });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const me = await administrador();
  if ("erro" in me) return me.erro;
  const { id } = await ctx.params;
  const ok = pareceId(id) ? await getEngenheirosStore().remove(id) : false;
  if (!ok) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ ok });
}
