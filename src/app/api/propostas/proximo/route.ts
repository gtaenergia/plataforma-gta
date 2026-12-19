import { NextResponse } from "next/server";
import { proximoNumero } from "@/lib/propostas/numeracao";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/**
 * O número que a próxima proposta deve receber, para o configurador mostrar
 * ao abrir. Só consulta: a reserva acontece quando a proposta é salva pela
 * primeira vez (lib/propostas/numeracao.ts). A contagem é única para todos os
 * serviços; o parâmetro serviceKey das telas é aceito e não muda nada.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { seq, ano } = await proximoNumero();
  return NextResponse.json({ seq, ano });
}
