import { AppHeader } from "@/components/AppHeader";
import { DocumentosLista } from "@/components/documentos/DocumentosLista";
import { PageHeader } from "@/components/ui";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { requirePageUser } from "@/lib/session";
import { garantirManuaisMovidos } from "@/lib/documentos/manuais-da-ajuda";
import { agendarLeituras, origemDaPagina } from "@/lib/documentos/leitura-para-assistente";

// A conferência da leitura dos documentos para a assistente segue depois da resposta, no tempo desta função.
export const maxDuration = 300;

/**
 * Documentos: os modelos e documentos internos da GTA para baixar, separados
 * por categoria e com pesquisa pelo nome. Pedido do dono, 15/12/2026, com a
 * recomendação de manter simples. Abre pelo menu do usuário.
 *
 * Todos veem e enviam; excluir, só o administrador.
 */
export default async function DocumentosPage() {
  const user = await requirePageUser();
  const admin = user.role === "admin";
  // Os manuais do antigo painel Ajuda entram aqui (ver `manuais-da-ajuda.ts`).
  await garantirManuaisMovidos();
  const [documentos, nomes] = await Promise.all([getDocumentosStore().list(), nomesDaEquipe()]);
  // Documento que ainda não foi lido para a assistente (ou cuja leitura parou) entra na fila aqui.
  agendarLeituras({ origem: await origemDaPagina() });

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={admin} />
      <main className="app-container-leitura space-y-6 py-8">
        <PageHeader title="Documentos" />
        <DocumentosLista
          inicial={documentos.map((d) => ({ ...d, enviadoPorNome: nomes(d.enviadoPor) ?? d.enviadoPorNome }))}
          podeExcluir={admin}
        />
      </main>
    </div>
  );
}
