import { AppHeader } from "@/components/AppHeader";
import { UsersAdmin } from "@/components/users/UsersAdmin";
import { BackLink, PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/session";

/** Gestão de usuários — restrito a administradores. */
export default async function AdminUsuariosPage() {
  const user = await requirePageUser({ requireAdmin: true });

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin />
      <main className="app-container py-8">
        <div className="mb-6">
          <BackLink href="/admin">Painel do administrador</BackLink>
          <div className="mt-2">
            <PageHeader title="Usuários" subtitle="Cadastre e gerencie quem tem acesso à plataforma." />
          </div>
        </div>
        <div>
          <UsersAdmin currentUserId={user.id} />
        </div>
      </main>
    </div>
  );
}
