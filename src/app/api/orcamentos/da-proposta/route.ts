import { NextResponse } from "next/server";
import { requirePermissaoApi } from "@/lib/rbac/guards";
import { temPermissao } from "@/lib/rbac/resolve";
import { redigirOrcamento } from "@/lib/orcamentos/store";
import { criarDaPropostaSchema } from "@/lib/orcamentos/types";
import { criarOrcamentoDaProposta } from "@/lib/orcamentos/da-proposta";
import { getPropostaStore } from "@/lib/propostas/store";

export const runtime = "nodejs";

/** Cria (ou reabre) um orçamento na esteira a partir de uma proposta gerada. */
export async function POST(req: Request) {
  const guard = await requirePermissaoApi("orcamentos.criar");
  if ("error" in guard) return guard.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = criarDaPropostaSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }

  const proposta = await getPropostaStore().get(parsed.data.propostaId);
  if (!proposta) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });

  const { orcamento, reaberto } = await criarOrcamentoDaProposta(proposta, guard.me);
  const verFinanceiro = await temPermissao(guard.me, "financeiro.ver");
  if (reaberto) return NextResponse.json({ orcamento: redigirOrcamento(orcamento, verFinanceiro), reaberto: true });
  return NextResponse.json({ orcamento: redigirOrcamento(orcamento, verFinanceiro) }, { status: 201 });
}
