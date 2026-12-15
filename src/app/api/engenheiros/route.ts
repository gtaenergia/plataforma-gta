import { NextResponse } from "next/server";
import { fichaSchema } from "@/lib/documentos/engenheiros";
import { getEngenheirosStore } from "@/lib/documentos/engenheiros-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/** As fichas dos engenheiros. Qualquer pessoa autenticada as vê (decisão do dono). */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  return NextResponse.json({ engenheiros: await getEngenheirosStore().list() });
}

/** Cadastra a ficha de um engenheiro. Só administrador. */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (me.role !== "admin") return NextResponse.json({ error: "Só administradores cadastram engenheiros." }, { status: 403 });
  const dados = fichaSchema.safeParse(await req.json().catch(() => null));
  if (!dados.success) {
    return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const engenheiro = await getEngenheirosStore().create(dados.data, me.email);
  return NextResponse.json({ engenheiro }, { status: 201 });
}
