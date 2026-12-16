import { AppHeader } from "@/components/AppHeader";
import { ConhecimentoPainel } from "@/components/admin/ConhecimentoPainel";
import { BackLink, PageHeader } from "@/components/ui";
import { resumoComNome } from "@/lib/assistente/conhecimento-rotas";
import { getConhecimentoStore } from "@/lib/assistente/conhecimento-store";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { requirePageUser } from "@/lib/session";

/**
 * A base de conhecimento da assistente: arquivos em Markdown com o que é da
 * GTA e não está nos dados da plataforma (ver `lib/assistente/conhecimento.ts`).
 * Só administradores: o que está aqui orienta as respostas para toda a equipe.
 */
export default async function AdminConhecimentoPage() {
  const user = await requirePageUser({ requireAdmin: true });
  const [arquivos, nomes] = await Promise.all([getConhecimentoStore().listar(), nomesDaEquipe()]);

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin />
      <main className="app-container py-8">
        <div className="mb-6">
          <BackLink href="/admin">Painel do administrador</BackLink>
          <div className="mt-2">
            <PageHeader
              title="Conhecimento da assistente"
              subtitle="Procedimentos, regras e informações da GTA que a assistente consulta para responder."
            />
          </div>
        </div>
        <ConhecimentoPainel inicial={arquivos.map((a) => resumoComNome(a, nomes))} />
      </main>
    </div>
  );
}
