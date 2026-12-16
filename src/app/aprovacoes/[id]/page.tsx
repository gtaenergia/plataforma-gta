import { notFound } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { OrcamentoDetalhe } from "@/components/orcamentos/OrcamentoDetalhe";
import { requirePageUser } from "@/lib/session";
import { permissoesDoUsuario } from "@/lib/rbac/resolve";
import { getOrcamentoStore, redigirOrcamento } from "@/lib/orcamentos/store";
import { oneDriveConfigurado } from "@/lib/onedrive/graph";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";

export default async function OrcamentoPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requirePageUser();
  const { id } = await params;
  const orc = await getOrcamentoStore().get(id);
  if (!orc) notFound();
  const perms = Array.from(await permissoesDoUsuario(user));
  // `permissoesDoUsuario` já devolve TODAS as chaves para quem é admin, então
  // esta checagem cobre o super-usuário sem caso especial.
  const verFinanceiro = perms.includes("financeiro.ver");

  // A conversa da proposta, quando houver: é de lá que sai a próxima revisão.
  let linkDaConversa: string | null = null;
  if (orc.propostaId) {
    const conversa = await getConversasStore().porProposta(orc.propostaId).catch(() => null);
    if (conversa) linkDaConversa = `/nova/proposta-ia/${conversa.id}`;
    else if ((await getPropostaStore().get(orc.propostaId))?.serviceKey === SERVICO_IA) linkDaConversa = `/nova/proposta-ia?proposta=${orc.propostaId}`;
  }

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="app-container-leitura py-8">
        <OrcamentoDetalhe inicial={redigirOrcamento(orc, verFinanceiro)!} perms={perms} currentEmail={user.email} isAdmin={user.role === "admin"} oneDriveAtivo={oneDriveConfigurado()} linkDaConversa={linkDaConversa} />
      </main>
    </div>
  );
}
