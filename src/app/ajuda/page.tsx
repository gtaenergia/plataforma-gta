import Link from "next/link";
import { AppHeader } from "@/components/AppHeader";
import { ManuaisAjuda } from "@/components/ajuda/ManuaisAjuda";
import { SERVICOS_COM_AJUDA } from "@/components/ajuda/disponivel";
import { ServiceIcon } from "@/components/ServiceIcon";
import { PageHeader, SectionCard } from "@/components/ui";
import { getManuaisStore } from "@/lib/ajuda/manuais-store";
import { requirePageUser } from "@/lib/session";
import { SERVICES } from "@/services/registry";

/**
 * Ajuda: o lugar de onde se baixam os manuais da plataforma, e o índice dos
 * guias "Como precificar" de cada serviço (que já existiam, mas só eram
 * alcançados por dentro de cada configurador).
 *
 * A lista de manuais chega pronta do servidor; o envio e a edição, só para
 * administradores, ficam no componente.
 */
export default async function AjudaPage() {
  const user = await requirePageUser();
  const manuais = await getManuaisStore().list();
  const guias = SERVICES.filter((s) => SERVICOS_COM_AJUDA.has(s.key));

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="app-container-leitura space-y-6 py-8">
        <PageHeader title="Ajuda" subtitle="Manuais para baixar e guias de uso da plataforma." />

        <ManuaisAjuda inicial={manuais} podeEditar={user.role === "admin"} />

        {guias.length > 0 && (
          <SectionCard title="Como precificar cada serviço" subtitle="O guia de cada configurador: o que entra no preço, de onde vêm os valores e o que conferir antes de gerar a proposta.">
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {guias.map((s) => (
                <li key={s.key}>
                  <Link
                    href={`/ajuda/${s.key}`}
                    className="toque flex items-center gap-2.5 rounded-md border border-slate-200 px-3 py-2 text-sm text-gta-navy transition hover:border-gta-indigo hover:text-gta-indigo dark:border-slate-700 dark:text-slate-100 dark:hover:border-indigo-400 dark:hover:text-indigo-300"
                  >
                    <ServiceIcon serviceKey={s.key} className="h-4 w-4 shrink-0" />
                    <span className="min-w-0">{s.label}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </SectionCard>
        )}
      </main>
    </div>
  );
}
