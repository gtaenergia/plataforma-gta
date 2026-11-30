"use client";

import { useMemo } from "react";
import { EmptyState, Kpi, KpiGrid, Marca, SectionCard } from "@/components/ui";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import {
  compararComReferencia,
  cumprimentoDoPlanejado,
  intervalosDoDia,
  minutosPorMeta,
  ordenarMetas,
  resumirMetas,
  situacaoNoPlano,
  textoIntervalos,
  textoPlanejado,
} from "@/lib/expediente/regras";
import {
  estaEncerrado,
  exigePlano,
  motivoAlteracaoLabel,
  statusMetaLabel,
  type AlteracaoPlano,
  type DiaExpediente,
  type Meta,
  type MotivoAlteracao,
  type PlanoSemana,
} from "@/lib/expediente/types";
import type { Task } from "@/lib/tasks/types";
import { formatarDuracao, type TimeEntry } from "@/lib/tracker/types";
import { LinhaCancelada, MarcasDoPlano } from "./AlteracaoMeta";
import { TOM_STATUS, rotuloDia, rotuloDiaCurto, ymdLocal } from "./comum";

/**
 * A semana de uma pessoa no formato da planilha "Controle de demanda":
 * Data · Horário · Metas · Realizado · Observações · Plano de ação.
 *
 * A diferença é que cada meta ocupa a sua linha — o "Realizado" deixa de ser
 * um só para o dia inteiro. Data e Horário se estendem pelas linhas do dia.
 *
 * Com o planejamento como referência, a meta que saiu do dia planejado continua
 * nele, esmaecida, com o destino e o motivo: sem isso, o dia mostrava menos
 * metas do que as planejadas e nada dizia por quê.
 */

/** A meta planejada para o dia e levada para outro — a linha esmaecida. */
interface Saida {
  metaId: string;
  descricao: string;
  para: string;
  motivo: MotivoAlteracao | "";
  detalhe: string;
}

interface LinhaDia {
  dia: string;
  metas: Meta[];
  saidas: Saida[];
  registro: DiaExpediente | null;
  horario: string;
  minutos: number;
  jornada: number;
}

export function SemanaMetas({
  desde, metas, dias, jornadas, plano, alteracoes, entradas, tarefas, onAbrirDia,
}: {
  desde: string;
  metas: Meta[];
  dias: DiaExpediente[];
  /** Dia → jornada em minutos, da pessoa exibida. */
  jornadas: Record<string, number>;
  /** O planejamento da semana, com a referência. */
  plano: PlanoSemana | null;
  alteracoes: AlteracaoPlano[];
  entradas: TimeEntry[];
  tarefas: Task[];
  onAbrirDia: (dia: string) => void;
}) {
  const hoje = ymdLocal(new Date());
  const comparacao = useMemo(() => (plano ? compararComReferencia(plano, metas, alteracoes) : null), [plano, metas, alteracoes]);
  const cumprimento = useMemo(() => cumprimentoDoPlanejado(plano, metas, alteracoes), [plano, metas, alteracoes]);
  const situacoes = useMemo(
    () => new Map(metas.map((m) => [m.id, situacaoNoPlano(m, plano, hoje, alteracoes, metas)])),
    [metas, plano, hoje, alteracoes],
  );

  const linhas = useMemo<LinhaDia[]>(() => {
    const saidas = new Map<string, Saida[]>();
    for (const r of [...(comparacao?.remanejadas ?? []), ...(comparacao?.levadasParaForaDaSemana ?? [])]) {
      const lista = saidas.get(r.de) ?? [];
      lista.push({ metaId: r.item.metaId, descricao: r.item.descricao, para: r.para, motivo: r.motivo, detalhe: r.detalhe });
      saidas.set(r.de, lista);
    }
    const todas = Array.from({ length: 7 }, (_, i) => somarDias(desde, i)).map((dia) => {
      const registro = dias.find((d) => d.dia === dia) ?? null;
      const { intervalos, minutos } = intervalosDoDia(entradas, dia);
      return {
        dia,
        metas: ordenarMetas(metas.filter((m) => m.dia === dia)),
        saidas: saidas.get(dia) ?? [],
        registro,
        horario: textoIntervalos(intervalos),
        minutos: estaEncerrado(registro) ? registro!.minutosApontados : minutos,
        jornada: jornadas[dia] ?? 0,
      };
    });
    // Fim de semana e feriado só aparecem quando há algo neles.
    return todas.filter((l) => l.jornada > 0 || l.metas.length > 0 || l.saidas.length > 0 || l.minutos > 0 || l.registro);
  }, [desde, metas, dias, jornadas, entradas, comparacao]);

  // Só o que já foi classificado: a meta pendente de um dia que ainda não
  // chegou não é descumprimento, e baixaria o número da semana à toa.
  const resumo = resumirMetas(metas.filter((m) => m.status !== "pendente"));
  const comJornada = linhas.filter((l) => l.jornada > 0 && l.dia <= hoje);
  const encerrados = linhas.filter((l) => estaEncerrado(l.registro)).length;
  const totalMin = linhas.reduce((s, l) => s + l.minutos, 0);
  const jornadaMin = linhas.reduce((s, l) => s + l.jornada, 0);
  const nomeTarefa = (id: string) => tarefas.find((t) => t.id === id)?.titulo;
  const porMeta = useMemo(() => minutosPorMeta(entradas), [entradas]);
  const horasDe = (id: string) => porMeta.get(id) ?? 0;
  const naoPlanejadas = comparacao?.naoPlanejadas ?? [];
  const minutosNaoPlanejadas = naoPlanejadas.reduce((s, m) => s + horasDe(m.id), 0);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <KpiGrid>
          <Kpi label="Dias encerrados" value={`${encerrados} de ${comJornada.length}`} destaque />
          <Kpi label="Metas concluídas" value={resumo.total ? `${resumo.completas} de ${resumo.total}` : "—"} />
          <Kpi label="Reprogramadas" value={String(resumo.reprogramadas)} tone={resumo.reprogramadas ? "amber" : undefined} />
          <Kpi label="Horas apontadas" value={`${formatarDuracao(totalMin)}${jornadaMin ? ` de ${formatarDuracao(jornadaMin)}` : ""}`} />
        </KpiGrid>
        {cumprimento && (
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {textoPlanejado(cumprimento, naoPlanejadas.length, minutosNaoPlanejadas)}
          </p>
        )}
      </div>

      {linhas.length === 0 ? (
        <EmptyState>Nenhum registro nesta semana.</EmptyState>
      ) : (
        <>
          {/* Desktop: a grade da planilha */}
          <SectionCard className="hidden md:block">
            <div className="overflow-x-auto">
              <table className="table-compacta">
                <thead>
                  <tr>
                    <th className="w-36 pb-2 text-left">Data</th>
                    <th className="w-40 pb-2 text-left">Horário</th>
                    <th className="pb-2 text-left">Meta</th>
                    <th className="w-24 pb-2 text-left">Horas</th>
                    <th className="w-32 pb-2 text-left">Realizado</th>
                    <th className="pb-2 text-left">Observação</th>
                    <th className="pb-2 text-left">Plano de ação</th>
                  </tr>
                </thead>
                <tbody>
                  {linhas.map((l) => {
                    const n = Math.max(1, l.metas.length + l.saidas.length);
                    const cabeca = (
                      <>
                        <td rowSpan={n} className="py-2 pr-3 align-top">
                          <button type="button" className="btn-link text-left text-sm" onClick={() => onAbrirDia(l.dia)}>
                            {rotuloDia(l.dia)}
                          </button>
                          <div className="mt-1"><SituacaoDia linha={l} hoje={hoje} /></div>
                        </td>
                        <td rowSpan={n} className="py-2 pr-3 align-top text-slate-700 dark:text-slate-300">
                          {l.horario ? <span className="whitespace-pre-line">{l.horario.replaceAll(" · ", "\n")}</span> : <span className="sem-valor">—</span>}
                          {l.minutos > 0 && <div className="hint">{formatarDuracao(l.minutos)}</div>}
                          {l.registro?.justificativaHorario && <div className="mt-1 hint">{l.registro.justificativaHorario}</div>}
                        </td>
                      </>
                    );
                    if (l.metas.length === 0 && l.saidas.length === 0) {
                      return (
                        <tr key={l.dia}>
                          {cabeca}
                          <td colSpan={5} className="py-2 sem-valor">Nenhuma meta registrada.</td>
                        </tr>
                      );
                    }
                    return [
                      ...l.metas.map((m, i) => {
                        const cancelada = m.status === "cancelada";
                        const situacao = situacoes.get(m.id);
                        return (
                          // Só a primeira linha do dia leva a borda: as outras
                          // continuam o mesmo dia.
                          <tr key={m.id} className={i > 0 ? "!border-t-0" : ""}>
                            {i === 0 && cabeca}
                            <td className="py-2 pr-3 align-top">
                              <span className={cancelada ? "text-slate-500 line-through dark:text-slate-400" : "text-gta-navy dark:text-slate-100"}>
                                {m.descricao}
                              </span>
                              {nomeTarefa(m.tarefaId) && <div className="hint">Tarefa: {nomeTarefa(m.tarefaId)}</div>}
                              {m.reprogramadaDe && <div className="hint">Reprogramada de {fmtDiaMes(m.reprogramadaDe)}</div>}
                              {situacao && (
                                <div className="flex flex-wrap items-center gap-x-3">
                                  <MarcasDoPlano meta={m} situacao={situacao} />
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap py-2 pr-3 align-top tabular-nums text-slate-700 dark:text-slate-300">
                              {horasDe(m.id) > 0 ? formatarDuracao(horasDe(m.id)) : <span className="sem-valor">—</span>}
                            </td>
                            <td className="py-2 pr-3 align-top"><Marca tone={TOM_STATUS[m.status]}>{statusMetaLabel(m.status)}</Marca></td>
                            <td className="py-2 pr-3 align-top text-slate-700 dark:text-slate-300"><Observacao meta={m} /></td>
                            <td className="py-2 align-top text-slate-700 dark:text-slate-300"><PlanoAcao meta={m} /></td>
                          </tr>
                        );
                      }),
                      ...l.saidas.map((s, i) => (
                        <tr key={`saida-${s.metaId}`} className={l.metas.length + i > 0 ? "!border-t-0" : ""}>
                          {l.metas.length + i === 0 && cabeca}
                          <td className="py-2 pr-3 align-top sem-valor">{s.descricao}</td>
                          <td colSpan={4} className="py-2 align-top"><TextoSaida saida={s} /></td>
                        </tr>
                      )),
                    ];
                  })}
                </tbody>
              </table>
            </div>
          </SectionCard>

          {/* Celular: um cartão por dia */}
          <div className="space-y-3 md:hidden">
            {linhas.map((l) => (
              <SectionCard
                key={l.dia}
                title={<button type="button" className="btn-link text-left" onClick={() => onAbrirDia(l.dia)}>{rotuloDia(l.dia)}</button>}
                actions={<SituacaoDia linha={l} hoje={hoje} />}
              >
                <p className="text-sm text-slate-700 dark:text-slate-300">
                  {l.horario || <span className="sem-valor">Sem lançamentos</span>}
                  {l.minutos > 0 && <span className="hint"> · {formatarDuracao(l.minutos)}</span>}
                </p>
                {(l.metas.length > 0 || l.saidas.length > 0) && (
                  <ul className="mt-3 space-y-2">
                    {l.metas.map((m) => {
                      const cancelada = m.status === "cancelada";
                      const situacao = situacoes.get(m.id);
                      return (
                        <li key={m.id} className="text-sm">
                          <div className="flex items-start justify-between gap-2">
                            <span className={cancelada ? "min-w-0 text-slate-500 line-through dark:text-slate-400" : "min-w-0 text-gta-navy dark:text-slate-100"}>
                              {m.descricao}
                              {horasDe(m.id) > 0 && <span className="hint"> · {formatarDuracao(horasDe(m.id))}</span>}
                            </span>
                            {!cancelada && <Marca tone={TOM_STATUS[m.status]}>{statusMetaLabel(m.status)}</Marca>}
                          </div>
                          {situacao && (
                            <div className="flex flex-wrap items-center gap-x-3">
                              <MarcasDoPlano meta={m} situacao={situacao} />
                            </div>
                          )}
                          {cancelada && situacao ? (
                            <LinhaCancelada meta={m} situacao={situacao} />
                          ) : (
                            m.observacao && <p className="hint">Observação: {m.observacao}</p>
                          )}
                          {exigePlano(m.status) && m.motivo && <p className="hint">Motivo: {motivoAlteracaoLabel(m.motivo)}</p>}
                          {exigePlano(m.status) && m.planoAcao && <p className="hint">Plano de ação: <PlanoAcao meta={m} /></p>}
                        </li>
                      );
                    })}
                    {l.saidas.map((s) => (
                      <li key={`saida-${s.metaId}`} className="text-sm">
                        <span className="sem-valor">{s.descricao}</span>
                        <div><TextoSaida saida={s} /></div>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** "Remanejada para Sex 30/10 · Condição climática", e o detalhe. */
function TextoSaida({ saida }: { saida: Saida }) {
  return (
    <span className="hint">
      Remanejada para {rotuloDiaCurto(saida.para)}
      {saida.motivo && ` · ${motivoAlteracaoLabel(saida.motivo)}`}
      {saida.detalhe && ` · ${saida.detalhe}`}
    </span>
  );
}

/**
 * A observação da grade. Na meta não concluída, o motivo vem antes dela; na
 * cancelada, o motivo e o detalhe do cancelamento — é o mesmo campo.
 */
function Observacao({ meta }: { meta: Meta }) {
  const motivo = meta.status === "cancelada" || exigePlano(meta.status) ? motivoAlteracaoLabel(meta.motivo) : "";
  if (!motivo && !meta.observacao) return <span className="sem-valor">—</span>;
  return (
    <>
      {motivo && <span className="font-medium">{motivo}{meta.observacao ? ": " : ""}</span>}
      {meta.observacao}
    </>
  );
}

function PlanoAcao({ meta }: { meta: Meta }) {
  if (!exigePlano(meta.status) || !meta.planoAcao) return <span className="sem-valor">—</span>;
  const quando =
    meta.encaminhamento === "reprogramar" && meta.reprogramadaPara
      ? `Reprogramada para ${fmtDiaMes(meta.reprogramadaPara)}`
      : meta.encaminhamento === "aguardando"
        ? "Aguardando terceiro"
        : "";
  return (
    <>
      {meta.planoAcao}
      {quando && <span className="hint"> ({quando})</span>}
    </>
  );
}

function SituacaoDia({ linha, hoje }: { linha: LinhaDia; hoje: string }) {
  if (estaEncerrado(linha.registro)) return <Marca tone="green">Encerrado</Marca>;
  if (linha.dia > hoje) return linha.metas.length ? <Marca tone="slate">Planejado</Marca> : null;
  if (linha.dia === hoje) return <Marca tone="indigo">Em andamento</Marca>;
  // As mesmas situações e cores do painel da equipe.
  if (linha.metas.length) return <Marca tone="amber">Não encerrado</Marca>;
  return linha.jornada ? <Marca tone="red">Sem registro</Marca> : null;
}
