import { NextResponse } from "next/server";
import { custoEstimadoUsd } from "@/lib/proposta-ia/custo";
import { ORIGEM_USO, propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { getUsoStore } from "@/lib/assistente/uso-store";
import { limitesDoDia } from "@/lib/expediente/regras";
import { hojeEmSaoPaulo } from "@/lib/expediente/referencia";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/**
 * Se a proposta com IA está ligada (há chave da API no servidor) e, para o
 * administrador, quanto foi usado no mês — uma ESTIMATIVA; a conta de verdade
 * é a do Console da Anthropic.
 */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!propostaIaHabilitada()) return NextResponse.json({ habilitado: false });
  if (me.role !== "admin") return NextResponse.json({ habilitado: true });

  const inicioDoMes = limitesDoDia(`${hojeEmSaoPaulo().slice(0, 7)}-01`).desde;
  const resumo = await getUsoStore(ORIGEM_USO).resumoDesde(inicioDoMes);
  return NextResponse.json({
    habilitado: true,
    uso: { redacoes: resumo.perguntas, custoEstimadoUsd: Math.round(custoEstimadoUsd(resumo.tokens) * 100) / 100 },
  });
}
