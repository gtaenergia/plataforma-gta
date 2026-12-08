"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { Ban, CalendarClock, Pencil, RotateCcw, Send, X } from "lucide-react";
import { useAvisoNaoSalvo } from "@/components/useAvisoNaoSalvo";
import { Alert, Marca, SectionCard } from "@/components/ui";
import { diaDaSemana, somarDias } from "@/lib/capacidade/datas";
import {
  RECUSA_EXCLUIR_META_COM_HORAS,
  RECUSA_EXCLUIR_META_DO_PLANO,
  compararComReferencia,
  demandasDaSemana,
  fimDaMontagem,
  minutosPorMeta,
  ordenarMetas,
  referenciaFixa,
  situacaoNoPlano,
  type ComparacaoReferencia,
  type SituacaoNoPlano,
} from "@/lib/expediente/regras";
import {
  ehVariosDias,
  emAndamentoNoDia,
  estaEncerrado,
  metaNoDia,
  motivoAlteracaoLabel,
  statusMetaLabel,
  type AlteracaoPlano,
  type DiaExpediente,
  type Meta,
  type MotivoAlteracao,
  type PlanoSemana,
  type UpdateMetaInput,
} from "@/lib/expediente/types";
import type { Task } from "@/lib/tasks/types";
import type { TimeEntry } from "@/lib/tracker/types";
import { AlteracaoMeta, LinhaCancelada, MarcasDoPlano, SEM_CONEXAO_REATIVAR, type AcaoAlteracao } from "./AlteracaoMeta";
import { EdicaoMeta } from "./EdicaoMeta";
import { NovaMeta } from "./NovaMeta";
import { TOM_STATUS, acoesDaMeta, diaDoPeriodo, proximoDiaUtilAberto, rotuloDia, rotuloDiaCurto, textoPeriodo, ymdLocal } from "./comum";
import { useEdicaoPendente } from "./pendencias";

/**
 * O planejamento da semana: no primeiro dia útil, a pessoa lança as metas de
 * todos os dias numa tela só e envia a quem acompanha a equipe.
 *
 * O plano SÃO as metas dos dias — não há um segundo cadastro. As "Demandas"
 * do cabeçalho da planilha saem das tarefas vinculadas a elas. Assim, o ajuste
 * feito na quarta-feira já está no plano, sem ninguém precisar lembrar de
 * atualizar uma lista à parte.
 *
 * Enviado, o plano passa a valer como a referência da semana ("o planejado").
 * Até o fim do dia do envio ele continua livre; depois, o que mudou aparece em
 * "Alterações desde o envio". O motivo da mudança é opcional.
 *
 * A meta de vários dias aparece em todos os dias do período, como na grade e
 * na tela do dia — inclusive a que começou na semana anterior e continua nesta.
 * O plano (envio, contagem, demandas) a conta uma vez só: na semana em que ela
 * começa.
 */
export function PlanejamentoSemana({
  semana, metas, metasNosDias, dias, plano, alteracoes, entradas, tarefas, meEmail, editavel, planejando, setPlanejando, recarregar,
}: {
  /** Segunda-feira da semana. */
  semana: string;
  /** As metas que começam na semana: é delas o plano. */
  metas: Meta[];
  /** Tudo o que aparece nos dias: também a meta de vários dias que começou antes e continua na semana. */
  metasNosDias: Meta[];
  dias: DiaExpediente[];
  plano: PlanoSemana | null;
  alteracoes: AlteracaoPlano[];
  /** Lançamentos da semana: a meta com horas não muda de dia nem é excluída. */
  entradas: TimeEntry[];
  tarefas: Task[];
  meEmail: string;
  editavel: boolean;
  planejando: boolean;
  setPlanejando: (v: boolean) => void;
  recarregar: () => Promise<void>;
}) {
  const hoje = ymdLocal(new Date());
  const terminou = somarDias(semana, 7) <= hoje;
  const podeAgir = editavel && !terminou;

  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [fimDeSemana, setFimDeSemana] = useState(false);
  /**
   * Rascunhos não gravados: "nova-<dia>" (meta digitada e ainda não incluída),
   * "edicao-<dia>-<id>" (edição aberta) e "alteracao-<dia>-<id>" (mudar de dia
   * ou cancelar). O dia entra na chave porque a meta de vários dias aparece em
   * mais de um cartão, cada um com o seu painel.
   */
  const [rascunhos, setRascunhos] = useState<ReadonlySet<string>>(new Set());
  useAvisoNaoSalvo(rascunhos.size > 0);
  useEdicaoPendente("planejamento", rascunhos.size > 0);

  const demandas = useMemo(() => demandasDaSemana(metas, tarefas), [metas, tarefas]);
  const porMeta = useMemo(() => minutosPorMeta(entradas), [entradas]);
  const encerrados = useMemo(() => new Set(dias.filter(estaEncerrado).map((d) => d.dia)), [dias]);
  // A cancelada saiu do plano: o envio e a contagem dele também a deixam de fora.
  const vigentes = metas.filter((m) => m.status !== "cancelada");
  const fixa = referenciaFixa(plano, hoje);
  const comparacao = useMemo(
    () => (plano && fixa ? compararComReferencia(plano, metas, alteracoes) : null),
    [plano, fixa, metas, alteracoes],
  );

  const marcarRascunho = useCallback((chave: string, tem: boolean) => {
    setRascunhos((s) => {
      if (s.has(chave) === tem) return s;
      const n = new Set(s);
      if (tem) n.add(chave);
      else n.delete(chave);
      return n;
    });
  }, []);

  const todosDias = Array.from({ length: 7 }, (_, i) => somarDias(semana, i));
  // Sábado e domingo só entram se tiverem metas — ou se a pessoa pedir: há
  // semana em que se trabalha no sábado.
  const diasVisiveis = todosDias.filter(
    (d) => fimDeSemana || (diaDaSemana(d) >= 1 && diaDaSemana(d) <= 5) || metasNosDias.some((m) => metaNoDia(m, d)),
  );
  const haDiasOcultos = diasVisiveis.length < todosDias.length;

  async function adicionar(dia: string, descricao: string, tarefaId: string, diaFim: string): Promise<boolean> {
    setErro(null);
    const res = await fetch("/api/expediente/metas", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dia, descricao, tarefaId, diaFim }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setErro(data.error ?? "Não foi possível incluir a meta.");
      return false;
    }
    await recarregar();
    return true;
  }

  /** Devolve a recusa da meta protegida, para a linha abrir o cancelamento com ela. */
  async function excluir(meta: Meta): Promise<string | null> {
    if (!confirm(`Excluir a meta “${meta.descricao}”?`)) return null;
    setErro(null);
    const res = await fetch(`/api/expediente/metas/${meta.id}`, { method: "DELETE" });
    const data = await res.json().catch(() => ({}));
    await recarregar();
    if (data.error === RECUSA_EXCLUIR_META_DO_PLANO || data.error === RECUSA_EXCLUIR_META_COM_HORAS) return data.error;
    if (!res.ok) setErro(data.error ?? "Não foi possível excluir a meta.");
    return null;
  }

  /** Grava a edição da meta; devolve a recusa do servidor, para o painel mostrá-la. */
  async function editar(meta: Meta, patch: UpdateMetaInput): Promise<string | null> {
    setErro(null);
    try {
      const res = await fetch(`/api/expediente/metas/${meta.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) return data.error ?? "Não foi possível gravar a alteração.";
    } catch {
      return "Sem conexão com o servidor. A alteração não foi gravada.";
    }
    await recarregar();
    return null;
  }

  /** A cancelada volta a pendente; o motivo e o detalhe ficam no registro. */
  async function reativar(meta: Meta): Promise<string | null> {
    setErro(null);
    const res = await fetch(`/api/expediente/metas/${meta.id}/alteracao`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ acao: "reativar" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return data.error ?? "Não foi possível reativar a meta.";
    await recarregar();
    return null;
  }

  async function enviar() {
    // A meta digitada e não incluída sairia do envio calada; a edição aberta e
    // não gravada também.
    const metaNaoIncluida = [...rascunhos].some((k) => k.startsWith("nova-"));
    if (metaNaoIncluida && !confirm("Há uma meta digitada e não incluída. Enviar o planejamento sem ela?")) return;
    const edicaoAberta = [...rascunhos].some((k) => k.startsWith("edicao-"));
    if (edicaoAberta && !confirm("Há uma edição de meta não gravada. Enviar o planejamento sem ela?")) return;
    setErro(null);
    setAviso(null);
    setEnviando(true);
    try {
      const res = await fetch(`/api/expediente/semanas/${semana}/enviar`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível enviar o planejamento.");
        return;
      }
      setAviso(
        data.avisados === 1
          ? "Planejamento enviado. 1 pessoa da equipe foi avisada."
          : data.avisados
            ? `Planejamento enviado. ${data.avisados} pessoas da equipe foram avisadas.`
            : "Planejamento enviado.",
      );
      setPlanejando(false);
      await recarregar();
    } finally {
      setEnviando(false);
    }
  }

  const quando = plano
    ? new Date(plano.enviadoEm).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "";
  // Antes de a referência fixar (e na semana enviada antes de ela existir), só a
  // contagem é comparada: é o que o envio guarda. Depois, a lista de alterações
  // toma o lugar dela — a troca de uma meta por outra mantinha a contagem igual
  // e passava sem aviso.
  const mudouDepois = plano !== null && !fixa && plano.metas !== vigentes.length;
  const enviado = plano ? `Enviado em ${quando}${plano.envios > 1 ? " (atualizado)" : ""} a quem acompanha a equipe.` : "";

  return (
    <div className="space-y-4">
      {erro && <Alert tone="red">{erro}</Alert>}
      {aviso && <Alert tone="green">{aviso}</Alert>}

      <SectionCard
        title="Planejamento da semana"
        subtitle={
          plano
            ? `${enviado}${podeAgir ? ` ${janelaDoPlano(plano, fixa, hoje)}` : ""}`
            : editavel && !terminou
              ? "No primeiro dia útil, lance as metas de cada dia da semana e envie o planejamento a quem acompanha a equipe. Enviado, ele passa a valer como o planejado da semana."
              : "Planejamento não enviado."
        }
      >
        <div className="space-y-2">
          {/* No corpo, e não nas ações do cartão: o contêiner das ações não
              encolhe, e no celular os dois botões saíam para fora do cartão. */}
          {podeAgir && (
            <div className="flex flex-wrap gap-2 pb-1">
              <button type="button" className="btn-secondary w-full justify-center sm:w-auto" onClick={() => setPlanejando(!planejando)}>
                {planejando ? "Ver a grade" : "Planejar a semana"}
              </button>
              <button type="button" className="btn-primary w-full justify-center sm:w-auto" onClick={enviar} disabled={enviando || vigentes.length === 0}>
                <Send className="h-4 w-4" aria-hidden />
                {enviando ? "Enviando…" : plano ? "Reenviar planejamento" : "Enviar planejamento"}
              </button>
            </div>
          )}
          <p className="text-sm text-slate-700 dark:text-slate-300">
            <span className="font-medium">Demandas da semana: </span>
            {demandas.length > 0 ? demandas.join(" · ") : <span className="sem-valor">nenhuma tarefa vinculada às metas</span>}
          </p>
          {demandas.length === 0 && metas.length > 0 && (
            <p className="hint">As demandas aparecem aqui quando as metas estão vinculadas a tarefas.</p>
          )}
          {podeAgir && mudouDepois && (
            <p className="hint">
              A semana tem {vigentes.length === 1 ? "1 meta" : `${vigentes.length} metas`}; o envio tinha {plano!.metas}. Reenvie para atualizar quem acompanha a equipe.
            </p>
          )}
          {comparacao && <AlteracoesDesdeOEnvio c={comparacao} />}
        </div>
      </SectionCard>

      {podeAgir && planejando && (
        <div className="space-y-3">
          {diasVisiveis.map((dia) => {
            const registro = dias.find((d) => d.dia === dia) ?? null;
            const encerrado = estaEncerrado(registro);
            const doDia = ordenarMetas(metasNosDias.filter((m) => metaNoDia(m, dia)));
            // Dia que passou ou já foi encerrado não recebe meta nova pelo planejamento.
            const aberto = !encerrado && dia >= hoje;
            return (
              <SectionCard
                key={dia}
                title={rotuloDia(dia)}
                actions={encerrado ? <Marca tone="green">Encerrado</Marca> : dia < hoje ? <Marca tone="slate">Dia passado</Marca> : null}
              >
                {doDia.length === 0 ? (
                  <p className="sem-valor text-sm">Nenhuma meta para este dia.</p>
                ) : (
                  <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                    {doDia.map((m) => (
                      <MetaDoPlano
                        key={m.id}
                        meta={m}
                        dia={dia}
                        situacao={situacaoNoPlano(m, plano, hoje, alteracoes, metasNosDias)}
                        tarefa={tarefas.find((t) => t.id === m.tarefaId)}
                        tarefas={tarefas}
                        meEmail={meEmail}
                        aberto={aberto}
                        minutos={porMeta.get(m.id) ?? 0}
                        temLancamento={porMeta.has(m.id)}
                        hoje={hoje}
                        sugestao={proximoDiaUtilAberto(hoje > dia ? hoje : dia, encerrados)}
                        onExcluir={() => excluir(m)}
                        onEditar={(patch) => editar(m, patch)}
                        onReativar={() => reativar(m)}
                        onAlterado={recarregar}
                        onRascunho={(tem) => marcarRascunho(`alteracao-${dia}-${m.id}`, tem)}
                        onRascunhoEdicao={(tem) => marcarRascunho(`edicao-${dia}-${m.id}`, tem)}
                      />
                    ))}
                  </ul>
                )}
                {aberto && (
                  <NovaMeta
                    idBase={`plano-${dia}`}
                    dia={dia}
                    compacto
                    tarefas={tarefas}
                    meEmail={meEmail}
                    onAdicionar={(descricao, tarefaId, diaFim) => adicionar(dia, descricao, tarefaId, diaFim)}
                    onRascunho={(tem) => marcarRascunho(`nova-${dia}`, tem)}
                  />
                )}
              </SectionCard>
            );
          })}
          {haDiasOcultos && (
            <button type="button" className="btn-link text-sm" onClick={() => setFimDeSemana(true)}>
              Incluir sábado e domingo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * O que a janela de montagem permite, dito no subtítulo. Na semana enviada
 * antes da referência existir, o caminho é reenviar.
 */
function janelaDoPlano(plano: PlanoSemana, fixa: boolean, hoje: string): string {
  if (!plano.referenciaEm) return "Reenvie o planejamento para que ele passe a valer como o planejado da semana.";
  if (fixa) return "As mudanças no plano ficam registradas em Alterações desde o envio.";
  const fim = fimDaMontagem(plano);
  const rotulo = rotuloDia(fim);
  const ate = fim === hoje ? "Até o fim de hoje" : `Até o fim de ${rotulo.charAt(0).toLowerCase()}${rotulo.slice(1)}`;
  return `${ate}, o plano pode ser ajustado sem registro; depois disso, as mudanças ficam registradas em Alterações desde o envio.`;
}

/**
 * Uma meta do planejamento, com os mesmos botões do dia — mudar de dia, editar
 * (descrição, tarefa e período), excluir ou, na meta protegida, cancelar — e o
 * painel aberto sob ela. Na meta de vários dias, os botões valem para a meta
 * inteira, em qualquer dia do período, como na tela do dia.
 */
function MetaDoPlano({
  meta, dia, situacao, tarefa, tarefas, meEmail, aberto, minutos, temLancamento, hoje, sugestao,
  onExcluir, onEditar, onReativar, onAlterado, onRascunho, onRascunhoEdicao,
}: {
  meta: Meta;
  /** O dia do cartão: na meta de vários dias, um dos dias do período. */
  dia: string;
  situacao: SituacaoNoPlano;
  tarefa?: Task;
  tarefas: Task[];
  meEmail: string;
  /** Dia aberto e de hoje em diante: só aí o planejamento mexe na meta. */
  aberto: boolean;
  minutos: number;
  /** Há lançamento ligado à meta, ainda que de 0 min (ver `acoesDaMeta`). */
  temLancamento: boolean;
  hoje: string;
  sugestao: string;
  onExcluir: () => Promise<string | null>;
  /** Devolve a recusa do servidor, ou null quando gravou. */
  onEditar: (patch: UpdateMetaInput) => Promise<string | null>;
  onReativar: () => Promise<string | null>;
  onAlterado: () => Promise<void>;
  onRascunho: (tem: boolean) => void;
  onRascunhoEdicao: (tem: boolean) => void;
}) {
  const [painel, setPainel] = useState<{ acao: AcaoAlteracao; aviso?: string } | null>(null);
  // Um painel por vez: a edição e o mudar de dia/cancelar abrem no mesmo lugar.
  const [editando, setEditando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  // Dois toques rápidos enviavam dois pedidos, e a recusa do segundo aparecia sob
  // a meta que o primeiro acabara de reativar. O ref barra o segundo toque antes
  // mesmo de o estado desabilitar o botão.
  const [reativando, setReativando] = useState(false);
  const travaReativar = useRef(false);
  const cancelada = meta.status === "cancelada";
  // O cronômetro não aparece no planejamento; a meta com ele correndo já tem
  // minutos, e o servidor confere de novo.
  const acoes = acoesDaMeta(meta, situacao.noPlano, minutos, false, hoje, temLancamento);

  async function remover() {
    setRecusa(null);
    setEditando(false);
    if (acoes.remover === "cancelar") {
      setPainel(painel?.acao === "cancelar" ? null : { acao: "cancelar" });
      return;
    }
    const recusada = await onExcluir();
    if (!recusada) return;
    // Só a pendente se cancela; a já classificada segue pelo encerramento.
    if (meta.status === "pendente") setPainel({ acao: "cancelar", aviso: recusada });
    else setRecusa(recusada);
  }

  async function reativar() {
    if (travaReativar.current) return;
    travaReativar.current = true;
    setReativando(true);
    try {
      setRecusa(await onReativar());
    } catch {
      setRecusa(SEM_CONEXAO_REATIVAR);
    } finally {
      travaReativar.current = false;
      setReativando(false);
    }
  }

  return (
    <li className="py-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-48">
          <p className={`text-sm ${cancelada ? "text-slate-500 line-through dark:text-slate-400" : "text-gta-navy dark:text-slate-100"}`}>
            {meta.descricao}
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            {ehVariosDias(meta) && <span className="hint">Vários dias: {textoPeriodo(meta)} · {diaDoPeriodo(meta, dia)}</span>}
            {tarefa && <span className="hint">Tarefa: {tarefa.titulo}</span>}
            <MarcasDoPlano meta={meta} situacao={situacao} />
          </div>
          {cancelada && <LinhaCancelada meta={meta} situacao={situacao} />}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {/* O resultado é do último dia; antes dele, a meta de vários dias está em andamento. */}
          {!cancelada && meta.status !== "pendente" && !emAndamentoNoDia(meta, dia) && (
            <Marca tone={TOM_STATUS[meta.status]}>{statusMetaLabel(meta.status)}</Marca>
          )}
          {aberto && cancelada && (
            <button type="button" className="btn-link toque text-sm" onClick={reativar} disabled={reativando}>
              <RotateCcw className="h-4 w-4" aria-hidden /> {reativando ? "Reativando…" : "Reativar"}
            </button>
          )}
          {aberto && !cancelada && acoes.podeMudarDia && (
            <button
              type="button"
              className="icon-btn icon-btn-neutro"
              onClick={() => { setRecusa(null); setEditando(false); setPainel(painel?.acao === "mudar_dia" ? null : { acao: "mudar_dia" }); }}
              aria-label={`Mudar de dia a meta “${meta.descricao}”`}
              aria-expanded={painel?.acao === "mudar_dia"}
              title="Mudar de dia"
            >
              <CalendarClock className="h-4 w-4" aria-hidden />
            </button>
          )}
          {aberto && !cancelada && (
            <button
              type="button"
              className="icon-btn icon-btn-neutro"
              onClick={() => { setRecusa(null); setPainel(null); setEditando(!editando); }}
              aria-label={`Editar a meta “${meta.descricao}”`}
              aria-expanded={editando}
              title="Editar a meta"
            >
              <Pencil className="h-4 w-4" aria-hidden />
            </button>
          )}
          {aberto && !cancelada && acoes.remover === "cancelar" && (
            <button
              type="button"
              className="icon-btn"
              onClick={remover}
              aria-label={`Cancelar a meta “${meta.descricao}”`}
              aria-expanded={painel?.acao === "cancelar"}
              title="Cancelar meta"
            >
              <Ban className="h-4 w-4" aria-hidden />
            </button>
          )}
          {aberto && !cancelada && acoes.remover === "excluir" && (
            <button type="button" className="icon-btn" onClick={remover} aria-label={`Excluir a meta “${meta.descricao}”`} title="Excluir a meta">
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>
      {editando && !cancelada && (
        <EdicaoMeta
          idBase={`editar-${dia}-${meta.id}`}
          meta={meta}
          tarefas={tarefas}
          meEmail={meEmail}
          temLancamento={temLancamento}
          onGravar={onEditar}
          onFechar={() => setEditando(false)}
          onRascunho={onRascunhoEdicao}
        />
      )}
      {painel && (
        <AlteracaoMeta
          key={`${painel.acao}-${painel.aviso ?? ""}`}
          idBase={`alteracao-${dia}-${meta.id}`}
          meta={meta}
          acaoInicial={painel.acao}
          podeMudarDia={acoes.podeMudarDia}
          semMudarDia={acoes.semMudarDia}
          semCancelar={acoes.semCancelar}
          sugestao={sugestao}
          hoje={hoje}
          aviso={painel.aviso}
          onConcluido={async () => {
            setPainel(null);
            await onAlterado();
          }}
          onFechar={() => setPainel(null)}
          onRascunho={onRascunho}
        />
      )}
      {recusa && <p className="field-error" role="alert">{recusa}</p>}
    </li>
  );
}

/**
 * O que mudou desde o planejado, depois que a referência fixou — para quem
 * planejou e, só leitura, para quem acompanha. As "retiradas" ficam de fora:
 * quem as tirou foi o reencerramento de outro dia, e não a pessoa.
 */
function AlteracoesDesdeOEnvio({ c }: { c: ComparacaoReferencia }) {
  const comMotivo = (texto: string, motivo: MotivoAlteracao | "") => [texto, motivoAlteracaoLabel(motivo)].filter(Boolean).join(" · ");
  const linhas = [
    ...c.canceladas.map((x) => ({
      chave: `cancelada-${x.item.metaId}`,
      descricao: x.item.descricao,
      texto: comMotivo(`${rotuloDiaCurto(x.item.dia)} · Cancelada`, x.motivo),
      detalhe: x.detalhe,
    })),
    ...[...c.remanejadas, ...c.levadasParaForaDaSemana].map((x) => ({
      chave: `remanejada-${x.item.metaId}`,
      descricao: x.item.descricao,
      texto: comMotivo(`${rotuloDiaCurto(x.de)} → ${rotuloDiaCurto(x.para)}`, x.motivo),
      detalhe: x.detalhe,
    })),
    ...c.naoPlanejadas.map((m) => ({
      chave: `nao-planejada-${m.id}`,
      descricao: m.descricao,
      texto: `${rotuloDiaCurto(m.dia)} · Não planejada`,
      detalhe: "",
    })),
  ];
  return (
    <div className="pt-1">
      <p className="text-sm font-medium text-gta-navy dark:text-slate-100">Alterações desde o envio</p>
      {linhas.length === 0 ? (
        <p className="hint">Nenhuma alteração desde o envio.</p>
      ) : (
        <ul className="mt-1 space-y-1.5">
          {linhas.map((l) => (
            <li key={l.chave} className="text-sm">
              <span className="text-gta-navy dark:text-slate-100">{l.descricao}</span>
              <span className="text-slate-700 dark:text-slate-300"> · {l.texto}</span>
              {l.detalhe && <span className="block hint">Motivo: {l.detalhe}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
