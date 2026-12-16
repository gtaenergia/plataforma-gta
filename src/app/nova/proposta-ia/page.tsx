import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { Inicio } from "@/components/proposta-ia/conversa/Inicio";
import { propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { conversaDaProposta } from "@/lib/proposta-ia/conversa/migracao";
import { getPropostaStore } from "@/lib/propostas/store";
import { pareceId } from "@/lib/documentos/envio";
import { requirePageUser } from "@/lib/session";
import { PropostaIaDesligada } from "./cabecalho";

/**
 * A Proposta com IA (desde 16/12/2026, uma conversa): a tela inicial com a
 * saudação e a caixa de texto. O endereço antigo `?proposta=ID` (Propostas,
 * CRM, favoritos) leva à conversa daquela proposta.
 */
export default async function PropostaIaPage({ searchParams }: { searchParams: Promise<{ proposta?: string }> }) {
  const user = await requirePageUser();
  const { proposta } = await searchParams;
  if (proposta && pareceId(proposta)) {
    const conversa = await conversaDaProposta(proposta, user);
    if (conversa) redirect(`/nova/proposta-ia/${conversa.id}`);
    const p = await getPropostaStore().get(proposta);
    if (p) redirect(`/nova/${p.serviceKey}?proposta=${p.id}`);
  }
  const admin = user.role === "admin";
  const primeiroNome = (user.name || user.email).trim().split(/\s+/)[0];

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={admin} />
      <main className="app-container py-6">{propostaIaHabilitada() ? <Inicio primeiroNome={primeiroNome} /> : <PropostaIaDesligada admin={admin} />}</main>
    </div>
  );
}
