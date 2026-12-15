import { redirect } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { PropostaIaAlteracoes } from "@/components/proposta-ia/PropostaIaAlteracoes";
import { propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { SERVICO_IA } from "@/lib/propostas/types";
import { requirePageUser } from "@/lib/session";
import { CabecalhoPropostaIa, PropostaIaDesligada } from "../cabecalho";

export default async function AlteracoesPropostaIaPage({ searchParams }: { searchParams: Promise<{ proposta?: string }> }) {
  const user = await requirePageUser();
  const { proposta } = await searchParams;
  // Sem proposta não há o que alterar: o começo é o formulário.
  if (!proposta) redirect(`/nova/${SERVICO_IA}`);

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="app-container py-8">
        <CabecalhoPropostaIa
          voltar={{ href: `/nova/${SERVICO_IA}?proposta=${encodeURIComponent(proposta)}`, rotulo: "Voltar à revisão" }}
          titulo="Alterações da proposta"
          subtitulo="Confira a prévia e peça as mudanças. Quando estiver bom, gere a proposta."
        />
        {propostaIaHabilitada() ? <PropostaIaAlteracoes propostaId={proposta} /> : <PropostaIaDesligada admin={user.role === "admin"} />}
      </main>
    </div>
  );
}
