import { AppHeader } from "@/components/AppHeader";
import { TrackerBoard } from "@/components/tracker/TrackerBoard";
import { PageHeader } from "@/components/ui";
import { ehYmdReal } from "@/lib/expediente/types";
import { requirePageUser } from "@/lib/session";
import { temPermissao } from "@/lib/rbac/resolve";

/**
 * Expediente: as metas do dia e as horas trabalhadas, num lugar só. Até 10/2026
 * a tela se chamava "Apontamentos" e só registrava horas; o endereço antigo
 * redireciona para cá (next.config.mjs).
 *
 * `usuario`, `dia` e `visao` na URL são o que os avisos usam para abrir direto
 * no dia de quem encerrou ou na semana de quem enviou o planejamento.
 */
export default async function ExpedientePage({
  searchParams,
}: {
  searchParams: Promise<{ usuario?: string; dia?: string; visao?: string }>;
}) {
  const user = await requirePageUser();
  // A CHAVE da permissão continua "tracker.*": ela está gravada nos cargos
  // (jsonb no banco), e renomeá-la revogaria em silêncio quem já a tem.
  // Só o texto que o usuário lê mudou.
  const podeVerEquipe = await temPermissao(user, "tracker.ver_equipe");

  const sp = await searchParams;
  // Sem a permissão, o pedido de outra pessoa cai no próprio usuário — a API
  // recusaria de qualquer forma.
  const usuarioInicial = podeVerEquipe && sp.usuario ? sp.usuario : user.email;
  const diaInicial = ehYmdReal(sp.dia) ? sp.dia : undefined;
  const visaoInicial = sp.visao === "semana" ? "semana" : undefined;

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="app-container py-8">
        <PageHeader title="Expediente" subtitle="Planejamento da semana, metas do dia, horas trabalhadas e encerramento do expediente." />
        <div className="mt-6">
          <TrackerBoard
            meEmail={user.email}
            meNome={user.name}
            podeVerEquipe={podeVerEquipe}
            usuarioInicial={usuarioInicial}
            diaInicial={diaInicial}
            visaoInicial={visaoInicial}
          />
        </div>
      </main>
    </div>
  );
}
