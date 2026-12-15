import { AppHeader } from "@/components/AppHeader";
import { ArmazenamentoPainel } from "@/components/admin/ArmazenamentoPainel";
import { BackLink, PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/session";

/** Consumo de banco e de arquivos — restrito a administradores. */
export default async function AdminArmazenamentoPage() {
  const user = await requirePageUser({ requireAdmin: true });

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin />
      <main className="app-container py-8">
        <div className="mb-6">
          <BackLink href="/admin">Painel do administrador</BackLink>
          <div className="mt-2">
            <PageHeader
              title="Armazenamento"
              subtitle="Quanto o banco e os arquivos estão ocupando — e o que está ocupando."
            />
          </div>
        </div>
        <div>
          <ArmazenamentoPainel />
        </div>
      </main>
    </div>
  );
}
