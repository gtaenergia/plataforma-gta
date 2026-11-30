import { NextResponse } from "next/server";
import { getExpedienteStore } from "@/lib/expediente/store";
import { ehYmdReal, estaEncerrado } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ dia: string }> };

/**
 * Reabre o expediente do usuário logado para correção.
 *
 * As metas já levadas para outros dias continuam lá até o próximo
 * encerramento, que as acerta (move, apaga ou mantém) conforme o que ficar
 * decidido. Apagá-las aqui perderia o que a pessoa eventualmente já registrou
 * nelas no outro dia.
 */
export async function POST(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { dia } = await ctx.params;
  if (!ehYmdReal(dia)) return NextResponse.json({ error: "Data inválida." }, { status: 400 });

  const store = getExpedienteStore();
  const atual = await store.getDia(me.email, dia);
  if (!atual || !estaEncerrado(atual)) {
    return NextResponse.json({ error: "Este dia não está encerrado." }, { status: 409 });
  }

  const registro = await store.salvarDia({ ...atual, encerradoEm: "" });
  return NextResponse.json({ dia: registro });
}
