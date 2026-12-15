import { AppHeader } from "@/components/AppHeader";
import { DocumentosLista } from "@/components/documentos/DocumentosLista";
import { EngenheirosLista } from "@/components/documentos/EngenheirosLista";
import { PageHeader } from "@/components/ui";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { getEngenheirosStore } from "@/lib/documentos/engenheiros-store";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { requirePageUser } from "@/lib/session";

/**
 * Documentos: os modelos e documentos internos da GTA para baixar, e as fichas
 * dos engenheiros (qualificação para procuração e carimbo). Pedido do dono,
 * 15/12/2026, com a recomendação de manter simples. Abre pelo menu do usuário.
 *
 * Todos veem tudo. Os documentos, qualquer pessoa envia e troca; excluir e
 * mexer nas fichas, só o administrador.
 */
export default async function DocumentosPage() {
  const user = await requirePageUser();
  const admin = user.role === "admin";
  const [documentos, engenheiros, nomes] = await Promise.all([getDocumentosStore().list(), getEngenheirosStore().list(), nomesDaEquipe()]);

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={admin} />
      <main className="app-container-leitura space-y-6 py-8">
        <PageHeader title="Documentos" subtitle="Modelos e documentos internos da GTA e os dados dos engenheiros." />
        <DocumentosLista
          inicial={documentos.map((d) => ({ ...d, enviadoPorNome: nomes(d.enviadoPor) ?? d.enviadoPorNome }))}
          podeExcluir={admin}
        />
        <EngenheirosLista inicial={engenheiros} podeEditar={admin} />
      </main>
    </div>
  );
}
