import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { AcaoRecusada, resolverCartao } from "@/lib/proposta-ia/conversa/acoes";

export const runtime = "nodejs";
// Abrir o configurador do Solar lê a fatura de energia: pode passar de um minuto.
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string; cartaoId: string }> };
const corpoSchema = z.object({ acao: z.enum(["confirmar", "cancelar"]) });

/**
 * O clique num cartão da conversa. A tela manda só o id do cartão e a escolha:
 * o que a ação faz foi decidido no servidor quando o cartão nasceu, e quem
 * clica age com a própria permissão.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id, cartaoId } = await ctx.params;
  if (!pareceId(id) || !pareceId(cartaoId)) return NextResponse.json({ error: "Cartão não encontrado." }, { status: 404 });
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = corpoSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Escolha inválida." }, { status: 422 });
  try {
    const r = await resolverCartao({ conversaId: id, cartaoId, acao: parsed.data.acao, me, sinal: req.signal });
    return NextResponse.json(r);
  } catch (e) {
    if (e instanceof AcaoRecusada) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("Proposta em conversa: o cartão falhou —", e);
    return NextResponse.json({ error: "A ação falhou por um erro interno da plataforma. Tente de novo." }, { status: 500 });
  }
}
