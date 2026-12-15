import { NextResponse } from "next/server";
import { MODULOS_EXTRAS, SERVICES } from "@/services/registry";
import { propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/**
 * Metadados públicos dos serviços — usados nos filtros e ações do histórico e
 * no pedido de proposta do CRM. A proposta com IA entra no fim, e só quando a
 * chave da API existe: sem ela, nem o histórico oferece reabri-la.
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const extras = propostaIaHabilitada() ? MODULOS_EXTRAS : [];
  const services = [...SERVICES, ...extras].map((s) => ({
    key: s.key,
    label: s.label,
    usesConfigurator: !!s.usesConfigurator,
    emDesenvolvimento: !!s.emDesenvolvimento,
  }));
  return NextResponse.json({ services });
}
