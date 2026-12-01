"use client";

import { useMemo } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Alert, Badge, EmptyState, Kpi, KpiGrid, Loading, Marca, SectionCard, type Tone } from "@/components/ui";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import {
  alteracoesEmOutrosDias,
  antecedencia,
  contagem,
  cumprimentoDoPlanejado,
  diaPlanejado,
  intervalosDoDia,
  resumirMetas,
} from "@/lib/expediente/regras";
import {
  MOTIVO_ENGANO,
  estaEncerrado,
  exigePlano,
  motivoAlteracaoLabel,
  type AlteracaoPlano,
  type Meta,
  type MotivoAlteracao,
} from "@/lib/expediente/types";
import { formatarDuracao, type TimeEntry } from "@/lib/tracker/types";
import type { Task } from "@/lib/tasks/types";
import { BotaoExportarPdf } from "./BotaoExportarPdf";
import { DIA_SEMANA_CURTO, addDias, rotuloDiaCurto, useEntradas, useExpediente, ymdLocal } from "./comum";

/**
 * O painel de quem acompanha a equipe: uma linha por pessoa, uma coluna para
 * o planejamento da semana e uma por dia, com o encerramento e quanto das
 * metas foi cumprido. É o que antes se reconstruía rolando o grupo do WhatsApp.
 *
 * A célula distingue quatro situações que a planilha misturava: encerrado,
 * não encerrado (havia metas), sem registro (havia jornada e nada foi lançado)
 * e dia sem expediente.
 *
 * As alterações no planejamento não têm aviso nem aprovação (decisão de 26/10):
 * é aqui que quem acompanha as vê, na hora — na coluna Planejamento, no
 * cumprimento do planejado e na seção "Alterações no planejamento".
 */

interface Celula {
  tone: Tone | null;
  rotulo: string;
  detalhe: string;
}

export function PainelEquipe({
  segunda, onTrocarSemana, onEstaSemana, nomeDe, tarefas, onVerPessoa, onVerSemana,
}: {
  segunda: Date;
  onTrocarSemana: (semanas: number) => void;
  onEstaSemana: () => void;
  nomeDe: (email: string) => string;
  /** Para o nome da tarefa de cada meta no PDF. */
  tarefas: Task[];
  onVerPessoa: (email: string, dia: string) => void;
  /** Abre a semana da pessoa na visão Semana. */
  onVerSemana: (email: string) => void;
}) {
  const desde = ymdLocal(segunda);
  const ate = somarDias(desde, 7);
  const { dados, carregando, erro } = useExpediente(desde, ate, "todos");
  const { entradas } = useEntradas(segunda, addDias(segunda, 7), "todos");
  const hoje = ymdLocal(new Date());

  const entradasDe = useMemo(() => {
    const mapa = new Map<string, TimeEntry[]>();
    for (const e of entradas) {
      if (!mapa.has(e.usuarioEmail)) mapa.set(e.usuarioEmail, []);
      mapa.get(e.usuarioEmail)!.push(e);
    }
    return mapa;
  }, [entradas]);

  const pessoas = dados.participantes;
  const todosDias = Array.from({ length: 7 }, (_, i) => somarDias(desde, i));
  // Sábado e domingo só viram coluna quando alguém tem jornada ou registro neles.
  const diasVisiveis = todosDias.filter(
    (d) =>
      pessoas.some((p) => (dados.jornadas[p]?.[d] ?? 0) > 0) ||
      dados.metas.some((m) => m.dia === d) ||
      dados.dias.some((x) => x.dia === d),
  );

  const planoDe = (email: string) => dados.semanas.find((s) => s.usuarioEmail === email && s.semana === desde);
  /** Só os registros feitos com a meta no planejamento fixo: o ajuste da montagem é livre. */
  const registrosDoPlano = useMemo(() => dados.alteracoes.filter((a) => a.noPlano), [dados.alteracoes]);

  function celula(email: string, dia: string): Celula {
    const registro = dados.dias.find((x) => x.usuarioEmail === email && x.dia === dia);
    const metas = dados.metas.filter((m) => m.usuarioEmail === email && m.dia === dia);
    const jornada = dados.jornadas[email]?.[dia] ?? 0;
    // Verde é "encerrou", com qualquer cumprimento: o número ao lado já diz
    // quanto. Âmbar fica reservado para o dia que não foi encerrado.
    if (estaEncerrado(registro)) {
      const r = resumirMetas(metas);
      return { tone: "green", rotulo: `${r.completas} de ${r.total}`, detalhe: formatarDuracao(registro!.minutosApontados) };
    }
    const minutos = intervalosDoDia(entradasDe.get(email) ?? [], dia).minutos;
    const horas = minutos > 0 ? formatarDuracao(minutos) : "";
    if (dia > hoje) {
      // A cancelada saiu do plano: contá-la como planejada diria o contrário.
      const planejadas = metas.filter((m) => m.status !== "cancelada").length;
      return planejadas
        ? { tone: "slate", rotulo: contagem(planejadas, "planejada", "planejadas"), detalhe: "" }
        : { tone: null, rotulo: "", detalhe: "" };
    }
    if (dia === hoje) {
      return metas.length || minutos
        ? { tone: "indigo", rotulo: "Em andamento", detalhe: horas }
        : { tone: null, rotulo: jornada ? "Sem registro" : "", detalhe: "" };
    }
    if (metas.length) return { tone: "amber", rotulo: "Não encerrado", detalhe: horas };
    if (jornada) return { tone: "red", rotulo: "Sem registro", detalhe: horas };
    return { tone: null, rotulo: "", detalhe: horas };
  }

  /**
   * O planejamento da semana de cada pessoa. "Não enviado" só depois que a
   * semana começou: antes disso, ainda não há atraso nenhum.
   */
  function planejamento(email: string): Celula {
    const plano = planoDe(email);
    if (plano) {
      const quando = new Date(plano.enviadoEm).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
      // Metas alteradas, pelo último registro de cada uma (a mesma conta do aviso
      // de encerramento): cancelar e reativar não mudou nada, e a meta que voltou
      // ao dia planejado está onde foi planejada.
      const registros = registrosDoPlano.filter((a) => a.usuarioEmail === email);
      const alteradas = alteracoesEmOutrosDias(registros, new Set(), (id) => diaPlanejado({ id }, plano, hoje, registros));
      const detalhe = [plano.envios > 1 ? `${quando}, atualizado` : quando, alteradas ? contagem(alteradas, "alteração", "alterações") : ""];
      return { tone: "green", rotulo: "Enviado", detalhe: detalhe.filter(Boolean).join(" · ") };
    }
    return desde <= hoje ? { tone: "amber", rotulo: "Não enviado", detalhe: "" } : { tone: null, rotulo: "", detalhe: "" };
  }

  // Dias passados com expediente esperado: é o denominador da disciplina.
  const esperados = pessoas.reduce(
    (s, p) => s + todosDias.filter((d) => d < hoje && ((dados.jornadas[p]?.[d] ?? 0) > 0 || dados.metas.some((m) => m.usuarioEmail === p && m.dia === d))).length,
    0,
  );
  const encerradosAntesDeHoje = dados.dias.filter((x) => estaEncerrado(x) && x.dia < hoje).length;
  // A soma dos numeradores e dos denominadores de cada pessoa: a média dos
  // percentuais daria à semana de uma meta o peso da de vinte.
  const cumprimento = pessoas.reduce<{ concluidas: number; base: number; desconsideradas: number } | null>((soma, p) => {
    const c = cumprimentoDoPlanejado(
      planoDe(p),
      dados.metas.filter((m) => m.usuarioEmail === p),
      dados.alteracoes.filter((a) => a.usuarioEmail === p),
    );
    if (!c) return soma;
    return {
      concluidas: (soma?.concluidas ?? 0) + c.concluidas,
      base: (soma?.base ?? 0) + c.base,
      desconsideradas: (soma?.desconsideradas ?? 0) + c.desconsideradas,
    };
  }, null);
  const aguardando = dados.metas.filter((m) => exigePlano(m.status) && m.encaminhamento === "aguardando");
  // Mais de um adiamento e ainda em aberto: é onde a demanda está travando.
  const adiadas = dados.metas.filter((m) => m.reprogramacoes > 1 && m.status === "pendente");

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="icon-btn" onClick={() => onTrocarSemana(-1)} aria-label="Semana anterior">
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <span className="text-sm font-medium text-gta-navy dark:text-slate-100">
            {fmtDiaMes(desde)} – {fmtDiaMes(somarDias(desde, 6))}
          </span>
          <button type="button" className="icon-btn" onClick={() => onTrocarSemana(1)} aria-label="Próxima semana">
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
          {!(hoje >= desde && hoje < ate) && (
            <button type="button" className="btn-link text-xs" onClick={onEstaSemana}>Esta semana</button>
          )}
        </div>
        <BotaoExportarPdf
          key={desde}
          className="self-start sm:self-auto"
          segunda={desde}
          usuario="todos"
          nomeDe={nomeDe}
          tarefas={tarefas}
          desabilitado={carregando || pessoas.length === 0}
        />
      </div>

      <KpiGrid>
        <Kpi label="Encerramentos até ontem" value={`${encerradosAntesDeHoje} de ${esperados}`} destaque />
        <Kpi
          label="Cumprimento do planejado"
          value={
            cumprimento ? (
              <>
                {cumprimento.concluidas} de {cumprimento.base}
                {/* Sempre ao lado: o número sem as desconsideradas esconderia
                    quantas metas a força maior tirou da conta. */}
                <span className="block text-xs font-normal text-slate-600 dark:text-slate-400">
                  {cumprimento.desconsideradas
                    ? contagem(cumprimento.desconsideradas, "desconsiderada", "desconsideradas")
                    : "Nenhuma desconsiderada"}
                </span>
              </>
            ) : (
              "—"
            )
          }
        />
        <Kpi label="Aguardando terceiro" value={String(aguardando.length)} tone={aguardando.length ? "amber" : undefined} />
        <Kpi label="Adiadas mais de uma vez" value={String(adiadas.length)} tone={adiadas.length ? "red" : undefined} />
      </KpiGrid>

      {carregando && pessoas.length === 0 ? (
        <Loading />
      ) : pessoas.length === 0 ? (
        <EmptyState>Ninguém registrou metas nas últimas semanas.</EmptyState>
      ) : (
        <>
          <SectionCard className="hidden md:block">
            <div className="overflow-x-auto">
              <table className="table-compacta">
                <thead>
                  <tr>
                    <th className="pb-2 text-left">Pessoa</th>
                    <th className="pb-2 text-left">Planejamento</th>
                    {diasVisiveis.map((d) => (
                      <th key={d} className={`pb-2 text-left ${d === hoje ? "text-gta-navy dark:text-slate-100" : ""}`}>
                        {DIA_SEMANA_CURTO[new Date(`${d}T12:00:00`).getDay()]} {fmtDiaMes(d)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {pessoas.map((p) => (
                    <tr key={p}>
                      <td className="py-2 pr-3 font-medium text-gta-navy dark:text-slate-100">{nomeDe(p)}</td>
                      <td className="py-1.5 pr-3">
                        <CelulaDia c={planejamento(p)} onClick={() => onVerSemana(p)} rotuloAcessivel={`${nomeDe(p)}, planejamento da semana`} />
                      </td>
                      {diasVisiveis.map((d) => (
                        <td key={d} className="py-1.5 pr-2">
                          <CelulaDia c={celula(p, d)} onClick={() => onVerPessoa(p, d)} rotuloAcessivel={`${nomeDe(p)}, ${fmtDiaMes(d)}`} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </SectionCard>

          <div className="space-y-3 md:hidden">
            {pessoas.map((p) => (
              <SectionCard key={p} title={nomeDe(p)}>
                <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                  <li className="flex items-center justify-between gap-2 py-1">
                    <span className="text-sm text-slate-700 dark:text-slate-300">Planejamento</span>
                    <CelulaDia c={planejamento(p)} onClick={() => onVerSemana(p)} rotuloAcessivel={`${nomeDe(p)}, planejamento da semana`} />
                  </li>
                  {diasVisiveis.map((d) => (
                    <li key={d} className="flex items-center justify-between gap-2 py-1">
                      <span className="text-sm text-slate-700 dark:text-slate-300">
                        {DIA_SEMANA_CURTO[new Date(`${d}T12:00:00`).getDay()]} {fmtDiaMes(d)}
                      </span>
                      <CelulaDia c={celula(p, d)} onClick={() => onVerPessoa(p, d)} rotuloAcessivel={`${nomeDe(p)}, ${fmtDiaMes(d)}`} />
                    </li>
                  ))}
                </ul>
              </SectionCard>
            ))}
          </div>
        </>
      )}

      {registrosDoPlano.length > 0 && (
        <AlteracoesNoPlanejamento
          registros={registrosDoPlano}
          diaPlanejadoDe={(a) =>
            diaPlanejado(
              { id: a.metaId },
              planoDe(a.usuarioEmail),
              hoje,
              registrosDoPlano.filter((x) => x.usuarioEmail === a.usuarioEmail),
            ) || a.diaDe
          }
          nomeDe={nomeDe}
          onVerPessoa={onVerPessoa}
        />
      )}

      {(aguardando.length > 0 || adiadas.length > 0) && (
        <SectionCard title="Pontos de atenção">
          <ul className="space-y-2">
            {adiadas.map((m) => (
              <ItemAtencao key={m.id} meta={m} nome={nomeDe(m.usuarioEmail)} onClick={() => onVerPessoa(m.usuarioEmail, m.dia)}>
                <Badge tone="red">Adiada {m.reprogramacoes} vezes</Badge>
              </ItemAtencao>
            ))}
            {aguardando.map((m) => (
              <ItemAtencao key={m.id} meta={m} nome={nomeDe(m.usuarioEmail)} onClick={() => onVerPessoa(m.usuarioEmail, m.dia)}>
                <Badge tone="amber">Aguardando terceiro</Badge>
              </ItemAtencao>
            ))}
          </ul>
        </SectionCard>
      )}
    </div>
  );
}

function CelulaDia({ c, onClick, rotuloAcessivel }: { c: Celula; onClick: () => void; rotuloAcessivel: string }) {
  if (!c.tone && !c.detalhe) return <span className="sem-valor">—</span>;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${rotuloAcessivel}: ${c.rotulo || "sem metas"}${c.detalhe ? `, ${c.detalhe}` : ""}`}
      className="toque rounded-md px-1.5 py-1 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-900/40"
    >
      {c.tone ? <Marca tone={c.tone}>{c.rotulo}</Marca> : <span className="sem-valor">Sem metas</span>}
      {c.detalhe && <span className="block pl-3.5 hint">{c.detalhe}</span>}
    </button>
  );
}

function ItemAtencao({ meta, nome, onClick, children }: { meta: Meta; nome: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <li className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
      <button type="button" className="toque min-w-0 text-left text-sm" onClick={onClick}>
        {/* Um filho só: no toque, o botão vira flex, e cada linha viraria uma coluna. */}
        <span className="block min-w-0">
          <span className="font-medium text-gta-navy dark:text-slate-100">{nome}</span>
          <span className="text-slate-700 dark:text-slate-300"> · {fmtDiaMes(meta.dia)} · {meta.descricao}</span>
          {meta.planoAcao && <span className="block hint">{meta.planoAcao}</span>}
        </span>
      </button>
      <span className="shrink-0">{children}</span>
    </li>
  );
}

const ANTECEDENCIA: Record<ReturnType<typeof antecedencia>, { tone: Tone; rotulo: string }> = {
  antes: { tone: "green", rotulo: "Com antecedência" },
  no_dia: { tone: "slate", rotulo: "No dia" },
  // Depois do dia planejado: a meta já estava atrasada quando o plano mudou.
  depois: { tone: "amber", rotulo: "Após o dia" },
};

/**
 * O registro das alterações no planejamento fixo da semana, mais recente
 * primeiro, com o total por motivo no fim. Entram também as reativações: sem
 * elas, a meta cancelada e reativada apareceria aqui como cancelada.
 *
 * "Lançada por engano" aparece na lista — é a forma de quem acompanha conferir
 * que o motivo não serviu para tirar do plano uma meta de verdade —, mas fica
 * fora do total, como de todos os números.
 */
function AlteracoesNoPlanejamento({
  registros, diaPlanejadoDe, nomeDe, onVerPessoa,
}: {
  registros: AlteracaoPlano[];
  diaPlanejadoDe: (a: AlteracaoPlano) => string;
  nomeDe: (email: string) => string;
  onVerPessoa: (email: string, dia: string) => void;
}) {
  const ordenados = [...registros].sort((a, b) => (a.criadoEm < b.criadoEm ? 1 : a.criadoEm > b.criadoEm ? -1 : 0));
  const porMotivo = new Map<MotivoAlteracao, number>();
  for (const a of registros) {
    if (a.tipo === "reativacao" || !a.motivo || a.motivo === MOTIVO_ENGANO) continue;
    porMotivo.set(a.motivo, (porMotivo.get(a.motivo) ?? 0) + 1);
  }
  const totais = [...porMotivo.entries()].sort((a, b) => b[1] - a[1]);

  return (
    <SectionCard title="Alterações no planejamento">
      <ul className="space-y-3">
        {ordenados.map((a) => {
          const planejado = diaPlanejadoDe(a);
          const mudanca =
            a.tipo === "mudanca_dia"
              ? `${rotuloDiaCurto(a.diaDe)} → ${rotuloDiaCurto(a.diaPara)}`
              : a.tipo === "cancelamento"
                ? "Cancelada"
                : "Reativada";
          // A volta ao dia planejado não pede motivo; dizer isso evita que a
          // linha sem motivo pareça uma pendência.
          const motivo =
            motivoAlteracaoLabel(a.motivo) || (a.tipo === "mudanca_dia" && a.diaPara === planejado ? "Retorno ao dia planejado" : "");
          const instante = new Date(a.criadoEm);
          const quando = `${instante.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })} às ${instante.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
          const marca = a.tipo === "reativacao" ? null : ANTECEDENCIA[antecedencia(a, planejado)];
          return (
            <li key={a.id} className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
              <button type="button" className="toque min-w-0 text-left text-sm" onClick={() => onVerPessoa(a.usuarioEmail, a.diaPara || a.diaDe)}>
                {/* Um filho só: no toque, o botão vira flex, e cada linha viraria uma coluna. */}
                <span className="block min-w-0">
                  <span className="font-medium text-gta-navy dark:text-slate-100">{nomeDe(a.usuarioEmail)}</span>
                  <span className="text-slate-700 dark:text-slate-300"> · {a.descricao}</span>
                  <span className="block text-slate-700 dark:text-slate-300">
                    {mudanca}
                    {motivo && ` · ${motivo}`}
                  </span>
                  {a.detalhe && <span className="block hint">Detalhe: {a.detalhe}</span>}
                  <span className="block hint">Registrada em {quando}</span>
                </span>
              </button>
              {marca && <span className="shrink-0"><Marca tone={marca.tone}>{marca.rotulo}</Marca></span>}
            </li>
          );
        })}
      </ul>
      {totais.length > 0 && (
        <p className="mt-4 border-t border-slate-100 pt-3 text-sm text-slate-700 dark:border-slate-700 dark:text-slate-300">
          <span className="font-medium">Total por motivo: </span>
          {totais.map(([m, n]) => `${motivoAlteracaoLabel(m)}: ${n}`).join(" · ")}
        </p>
      )}
    </SectionCard>
  );
}
