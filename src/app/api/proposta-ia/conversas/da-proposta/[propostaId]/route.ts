import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getPropostaStore } from "@/lib/propostas/store";
import { conversaDaProposta } from "@/lib/proposta-ia/conversa/migracao";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ propostaId: string }> };

/**
 * Para onde vai quem clica em "Abrir conversa" numa proposta (Propostas e
 * Aprovações): a conversa dela — trazida do formulário antigo, se for o caso —
 * ou o configurador, para a proposta montada lá sem conversa.
 */
export async function POST(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { propostaId } = await ctx.params;
  const p = pareceId(propostaId) ? await getPropostaStore().get(propostaId) : null;
  if (!p) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  const conversa = await conversaDaProposta(p.id, me);
  if (conversa) return NextResponse.json({ destino: `/nova/proposta-ia/${conversa.id}`, conversaId: conversa.id });
  return NextResponse.json({ destino: `/nova/${p.serviceKey}?proposta=${p.id}` });
}
