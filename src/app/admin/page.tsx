import Link from "next/link";
import { CalendarClock, HardDrive, ShieldCheck, Users, type LucideIcon } from "lucide-react";
import { AppHeader } from "@/components/AppHeader";
import { PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/session";

/**
 * Painel do administrador: as telas de administração da plataforma num lugar
 * só. Antes eram quatro itens soltos no menu do perfil; o dono pediu para
 * agrupar (15/12/2026) e o menu ficou com um item, "Painel do administrador".
 */
const AREAS: { href: string; titulo: string; descricao: string; Icone: LucideIcon }[] = [
  {
    href: "/admin/usuarios",
    titulo: "Gerenciar usuários",
    descricao: "Cadastre quem acessa a plataforma, defina o cargo e o acesso ao Financeiro, desative ou exclua contas.",
    Icone: Users,
  },
  {
    href: "/admin/cargos",
    titulo: "Cargos e permissões",
    descricao: "Crie cargos e defina o que cada um pode fazer na plataforma.",
    Icone: ShieldCheck,
  },
  {
    href: "/admin/planejamento",
    titulo: "Planejamento e capacidade",
    descricao: "Jornada de cada profissional, catálogo de demandas com a duração média e feriados, para indicar responsáveis e calcular prazos.",
    Icone: CalendarClock,
  },
  {
    href: "/admin/armazenamento",
    titulo: "Armazenamento",
    descricao: "Quanto o banco e os arquivos estão ocupando, e o que está ocupando.",
    Icone: HardDrive,
  },
];

export default async function PainelDoAdministradorPage() {
  const user = await requirePageUser({ requireAdmin: true });

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin />
      <main className="app-container py-8">
        <PageHeader title="Painel do administrador" subtitle="Usuários, permissões, planejamento da equipe e armazenamento da plataforma." />
        <div className="mt-6 grid gap-4 sm:grid-cols-2">
          {AREAS.map(({ href, titulo, descricao, Icone }) => (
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
