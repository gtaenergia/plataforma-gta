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
  ehVariosDias,
  emAndamentoNoDia,
  estaEncerrado,
  exigePlano,
  fimDaMeta,
  metaNoDia,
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
import { TOM_STATUS, rotuloDia, rotuloDiaCurto, textoPeriodo, ymdLocal } from "./comum";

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
 *
 * A meta de vários dias aparece em cada dia do período; o resultado dela, só no
 * último. As horas de cada linha são as do dia (pelo início do lançamento).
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
  /** Minutos de cada meta no dia, pelo início do lançamento. */
  porMetaNoDia: Map<string, number>;
}

export function SemanaMetas({
  desde, metas, dias, plano, alteracoes, entradas, tarefas, onAbrirDia,
}: {
  desde: string;
  /** As metas da semana, inclusive a de vários dias que começou antes e continua nela. */
  metas: Meta[];
  dias: DiaExpediente[];
  /** O planejamento da semana, com a referência. */
  plano: PlanoSemana | null;
  alteracoes: AlteracaoPlano[];
  entradas: TimeEntry[];
  tarefas: Task[];
  onAbrirDia: (dia: string) => void;
}) {
  const hoje = ymdLocal(new Date());
  const ate = somarDias(desde, 7);
  /** As metas que começam na semana: é delas o planejado. */
  const doPlano = useMemo(() => metas.filter((m) => m.dia >= desde && m.dia < ate), [metas, desde, ate]);
  const comparacao = useMemo(() => (plano ? compararComReferencia(plano, doPlano, alteracoes) : null), [plano, doPlano, alteracoes]);
  const cumprimento = useMemo(() => cumprimentoDoPlanejado(plano, doPlano, alteracoes), [plano, doPlano, alteracoes]);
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
        metas: ordenarMetas(metas.filter((m) => metaNoDia(m, dia))),
        saidas: saidas.get(dia) ?? [],
        registro,
        horario: textoIntervalos(intervalos),
        minutos: estaEncerrado(registro) ? registro!.minutosApontados : minutos,
        porMetaNoDia: minutosPorMeta(entradas.filter((e) => ymdLocal(new Date(e.inicio)) === dia)),
      };
    });
    // Sábado e domingo só aparecem quando há algo neles.
    const fimDeSemana = (d: string) => [0, 6].includes(new Date(`${d}T12:00:00`).getDay());
    return todas.filter((l) => !fimDeSemana(l.dia) || l.metas.length > 0 || l.saidas.length > 0 || l.minutos > 0 || l.registro);
  }, [desde, metas, dias, entradas, comparacao]);

  // O resultado da meta conta na semana do último dia dela. Só o que já foi
  // classificado: a meta pendente de um dia que ainda não chegou não é
  // descumprimento, e baixaria o número da semana à toa.
  const terminamNaSemana = metas.filter((m) => fimDaMeta(m) >= desde && fimDaMeta(m) < ate);
  const resumo = resumirMetas(terminamNaSemana.filter((m) => m.status !== "pendente"));
  const pendentes = terminamNaSemana.filter((m) => m.status === "pendente" && fimDaMeta(m) < hoje).length;
  const comAtividade = linhas.filter((l) => l.dia <= hoje && (l.metas.length > 0 || l.minutos > 0 || l.registro)).length;
  const encerrados = linhas.filter((l) => estaEncerrado(l.registro)).length;
  const totalMin = linhas.reduce((s, l) => s + l.minutos, 0);
  const nomeTarefa = (id: string) => tarefas.find((t) => t.id === id)?.titulo;
  const porMeta = useMemo(() => minutosPorMeta(entradas), [entradas]);
  const horasDe = (id: string) => porMeta.get(id) ?? 0;
  const naoPlanejadas = comparacao?.naoPlanejadas ?? [];
  const minutosNaoPlanejadas = naoPlanejadas.reduce((s, m) => s + horasDe(m.id), 0);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <KpiGrid>
          <Kpi label="Dias encerrados" value={comAtividade > encerrados ? `${encerrados} de ${comAtividade}` : String(encerrados)} destaque />
          <Kpi label="Metas concluídas" value={resumo.total ? `${resumo.completas} de ${resumo.total}` : "—"} />
          <Kpi label="Pendentes de dias passados" value={String(pendentes)} tone={pendentes ? "amber" : undefined} />
          <Kpi label="Horas apontadas" value={formatarDuracao(totalMin)} />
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
                        const emCurso = emAndamentoNoDia(m, l.dia);
                        const minutosNoDia = l.porMetaNoDia.get(m.id) ?? 0;
                        return (
                          // Só a primeira linha do dia leva a borda: as outras
                          // continuam o mesmo dia.
                          <tr key={m.id} className={i > 0 ? "!border-t-0" : ""}>
                            {i === 0 && cabeca}
                            <td className="py-2 pr-3 align-top">
                              <span className={cancelada ? "text-slate-500 line-through dark:text-slate-400" : "text-gta-navy dark:text-slate-100"}>
                                {m.descricao}
                              </span>
                              {ehVariosDias(m) && <div className="hint">Vários dias: {textoPeriodo(m)}</div>}
                              {nomeTarefa(m.tarefaId) && <div className="hint">Tarefa: {nomeTarefa(m.tarefaId)}</div>}
                              {m.reprogramadaDe && <div className="hint">Reprogramada de {fmtDiaMes(m.reprogramadaDe)}</div>}
                              {situacao && (
                                <div className="flex flex-wrap items-center gap-x-3">
                                  <MarcasDoPlano meta={m} situacao={situacao} />
                                </div>
                              )}
                            </td>
                            <td className="whitespace-nowrap py-2 pr-3 align-top tabular-nums text-slate-700 dark:text-slate-300">
                              {minutosNoDia > 0 ? formatarDuracao(minutosNoDia) : <span className="sem-valor">—</span>}
                            </td>
                            <td className="py-2 pr-3 align-top"><Realizado meta={m} dia={l.dia} /></td>
                            <td className="py-2 pr-3 align-top text-slate-700 dark:text-slate-300">
                              {emCurso ? <span className="sem-valor">—</span> : <Observacao meta={m} />}
                            </td>
                            <td className="py-2 align-top text-slate-700 dark:text-slate-300">
                              {emCurso ? <span className="sem-valor">—</span> : <PlanoAcao meta={m} />}
                            </td>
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
                      const emCurso = emAndamentoNoDia(m, l.dia);
                      const minutosNoDia = l.porMetaNoDia.get(m.id) ?? 0;
                      return (
                        <li key={m.id} className="text-sm">
                          <div className="flex items-start justify-between gap-2">
                            <span className={cancelada ? "min-w-0 text-slate-500 line-through dark:text-slate-400" : "min-w-0 text-gta-navy dark:text-slate-100"}>
                              {m.descricao}
                              {minutosNoDia > 0 && <span className="hint"> · {formatarDuracao(minutosNoDia)}</span>}
                            </span>
                            {!cancelada && <Realizado meta={m} dia={l.dia} />}
                          </div>
                          {ehVariosDias(m) && <p className="hint">Vários dias: {textoPeriodo(m)}</p>}
                          {situacao && (
                            <div className="flex flex-wrap items-center gap-x-3">
                              <MarcasDoPlano meta={m} situacao={situacao} />
                            </div>
                          )}
                          {cancelada && situacao ? (
                            <LinhaCancelada meta={m} situacao={situacao} />
                          ) : (
                            !emCurso && m.observacao && <p className="hint">Observação: {m.observacao}</p>
                          )}
                          {!emCurso && exigePlano(m.status) && m.motivo && <p className="hint">Motivo: {motivoAlteracaoLabel(m.motivo)}</p>}
                          {!emCurso && exigePlano(m.status) && m.planoAcao && <p className="hint">Plano de ação: <PlanoAcao meta={m} /></p>}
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
  return <>{meta.planoAcao}</>;
}

/** O status da meta; nos dias antes do último, a meta de vários dias mostra até quando vai. */
function Realizado({ meta, dia }: { meta: Meta; dia: string }) {
  if (emAndamentoNoDia(meta, dia)) return <Marca tone="slate">Até {rotuloDiaCurto(fimDaMeta(meta))}</Marca>;
  return <Marca tone={TOM_STATUS[meta.status]}>{statusMetaLabel(meta.status)}</Marca>;
}

function SituacaoDia({ linha, hoje }: { linha: LinhaDia; hoje: string }) {
  if (estaEncerrado(linha.registro)) return <Marca tone="green">Encerrado</Marca>;
  if (linha.dia > hoje) return linha.metas.length ? <Marca tone="slate">Planejado</Marca> : null;
  if (linha.dia === hoje) return <Marca tone="indigo">Em andamento</Marca>;
  // As mesmas situações e cores do painel da equipe.
  return linha.metas.length ? <Marca tone="amber">Não encerrado</Marca> : null;
}
