import { AppHeader } from "@/components/AppHeader";
import { PropostaIaFormulario } from "@/components/proposta-ia/PropostaIaFormulario";
import { UsoDoMes } from "@/components/proposta-ia/UsoDoMes";
import { propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { requirePageUser } from "@/lib/session";
import { CabecalhoPropostaIa, PropostaIaDesligada } from "./cabecalho";

export default async function PropostaIaPage({ searchParams }: { searchParams: Promise<{ proposta?: string }> }) {
  const user = await requirePageUser();
  const { proposta } = await searchParams;
  const admin = user.role === "admin";

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={admin} />
      <main className="app-container py-8">
        <CabecalhoPropostaIa
          voltar={{ href: "/", rotulo: "Voltar" }}
          titulo="Proposta com IA"
          subtitulo="Preencha os dados da proposta e descreva o serviço. O texto é redigido no padrão da GTA para você conferir e ajustar antes de gerar."
        />
        {propostaIaHabilitada() ? (
          <>
            {/* `key`: trocar de proposta pela URL recomeça a tela do zero. */}
            <PropostaIaFormulario key={proposta ?? "nova"} propostaId={proposta} />
            {admin && <UsoDoMes />}
          </>
        ) : (
          <PropostaIaDesligada admin={admin} />
        )}
      </main>
    </div>
  );
}
