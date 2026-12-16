import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { PageHeader } from "@/components/ui";
import { AREAS_DO_PAINEL } from "@/lib/admin/areas";
import { requirePageUser } from "@/lib/session";

/**
 * Painel do administrador: as telas de administração da plataforma num lugar
 * só (as áreas estão em `lib/admin/areas.ts`).
 */
export default async function PainelDoAdministradorPage() {
  const user = await requirePageUser({ requireAdmin: true });

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin />
      <main className="app-container py-8">
        <PageHeader title="Painel do administrador" subtitle="Usuários, permissões, planejamento da equipe, armazenamento e a base de conhecimento da assistente." />
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {AREAS_DO_PAINEL.map(({ href, titulo, descricao, Icone }) => (
            <Link
              key={href}
              href={href}
              className="group flex items-start gap-4 card p-4 transition hover:-translate-y-0.5 hover:border-gta-indigo hover:shadow-md sm:p-5 dark:hover:border-gta-indigo"
            >
              <span className="inline-flex shrink-0 rounded-lg bg-gta-indigo/10 p-2.5 text-gta-indigo dark:bg-gta-indigo/20 dark:text-indigo-300">
                <Icone className="h-6 w-6" aria-hidden />
              </span>
              <div className="min-w-0">
                <span className="font-semibold text-gta-navy group-hover:text-gta-indigo dark:text-slate-100">{titulo}</span>
                <p className="mt-1 subtitle">{descricao}</p>
              </div>
            </Link>
          ))}
        </div>
      </main>
    </div>
  );
}
