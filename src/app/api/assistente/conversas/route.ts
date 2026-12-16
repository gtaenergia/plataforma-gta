import { NextResponse } from "next/server";
import { getConversasStore } from "@/lib/assistente/conversas-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/** As conversas guardadas de quem pede, da mais recente para a mais antiga (só título, data e tamanho). */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  return NextResponse.json({ conversas: await getConversasStore().listar(me.email) });
}
