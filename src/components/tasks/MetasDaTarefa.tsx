import Link from "next/link";
import { Marca, SectionCard } from "@/components/ui";
import { TOM_STATUS } from "@/components/tracker/comum";
import type { HistoricoDaTarefa, MetaDaTarefa } from "@/lib/expediente/historico-tarefa";
import { statusMetaLabel } from "@/lib/expediente/types";
import { formatarDuracao } from "@/lib/tracker/types";

/**
 * As metas do Expediente vinculadas à tarefa, da mais recente para a mais
 * antiga: quem trabalhou nela, em que dia, com que resultado e quantas horas.
 *
 * A lista chega pronta do servidor (ver `historicoDeMetasDaTarefa`), já com o
 * que quem está vendo pode ver. Cada meta leva ao dia dela no Expediente — na
 * meta de vários dias, ao último, que é onde fica o resultado.
 */
export function MetasDaTarefa({ historico, meEmail }: { historico: HistoricoDaTarefa; meEmail: string }) {
  const { metas, totalMin, ocultas } = historico;
  return (
    <SectionCard
      title={`Metas do Expediente (${metas.length})`}
      subtitle="As metas do dia vinculadas a esta tarefa, da mais recente para a mais antiga."
      actions={
        totalMin > 0 ? (
          <span className="text-sm font-medium text-slate-600 dark:text-slate-400">Total apontado: {formatarDuracao(totalMin)}</span>
        ) : undefined
      }
    >
      {metas.length === 0 ? (
        <p className="hint">
          {ocultas > 0 ? "Nenhuma meta sua está vinculada a esta tarefa." : "Nenhuma meta do Expediente foi vinculada a esta tarefa."}
        </p>
      ) : (
        <ul className="space-y-2">
          {metas.map((m) => (
            <li key={m.id} className="subcard !p-3">
              <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
                <Link href={linkDoDia(m, meEmail)} className="min-w-0 font-medium text-gta-navy hover:text-gta-indigo hover:underline dark:text-slate-100 dark:hover:text-indigo-300">
                  {m.descricao}
                </Link>
                <span className="shrink-0">
                  {m.cronometrando ? <Marca tone="indigo">Em andamento</Marca> : <Marca tone={TOM_STATUS[m.status]}>{statusMetaLabel(m.status)}</Marca>}
                </span>
              </div>
              <p className="mt-0.5 hint">
                {periodo(m)} · {m.usuarioNome} · {m.minutos > 0 ? `${formatarDuracao(m.minutos)} apontados` : "Sem horas apontadas"}
              </p>
              {m.observacao && (
                <p className="mt-1 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
                  {m.status === "cancelada" ? "Motivo: " : ""}
                  {m.observacao}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {ocultas > 0 && (
        <p className="mt-3 hint">
          {ocultas === 1
            ? "Há 1 meta de outra pessoa nesta tarefa. Ela aparece para quem acompanha a equipe."
            : `Há ${ocultas} metas de outras pessoas nesta tarefa. Elas aparecem para quem acompanha a equipe.`}
        </p>
      )}
    </SectionCard>
  );
}

const dataBr = (ymd: string) => `${ymd.slice(8, 10)}/${ymd.slice(5, 7)}/${ymd.slice(0, 4)}`;

function periodo(m: Pick<MetaDaTarefa, "dia" | "fim">): string {
  return m.fim > m.dia ? `${dataBr(m.dia)} a ${dataBr(m.fim)}` : dataBr(m.dia);
}

/** O dia da meta no Expediente; com o e-mail, quando a meta é de outra pessoa. */
function linkDoDia(m: Pick<MetaDaTarefa, "fim" | "usuarioEmail">, meEmail: string): string {
  const qs = new URLSearchParams({ dia: m.fim });
  if (m.usuarioEmail.trim().toLowerCase() !== meEmail.trim().toLowerCase()) qs.set("usuario", m.usuarioEmail);
  return `/expediente?${qs}`;
}
