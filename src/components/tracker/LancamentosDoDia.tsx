"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, X } from "lucide-react";
import { ClienteInput } from "@/components/clientes/ClienteInput";
import { Combobox } from "@/components/Combobox";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { Alert, Badge, SectionCard } from "@/components/ui";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { metaParaRetomar } from "@/lib/expediente/regras";
import { estaEncerrado, ehYmdReal, fimDaMeta, type Meta } from "@/lib/expediente/types";
import { CATEGORIAS_PADRAO_TAREFA, type Task } from "@/lib/tasks/types";
import { rotuloParaLancamento, tarefasParaLancamento } from "@/lib/tasks/selecao";
import { fatiarPorDia, type Fatia } from "@/lib/tracker/dias";
import { duracaoMin, formatarDuracao, type TimeEntry } from "@/lib/tracker/types";
import { addDias, fmtCurta, formatarHMS, montarPeriodo, rotuloDia, segundaDaSemana, useExpediente, useMetasDoDia, ymdLocal } from "./comum";

/**
 * Valor do campo "Meta" para a atividade avulsa. O vazio ("") é "ainda não
 * escolhida", e existe para que o vínculo seja uma decisão de quem lança: com
 * uma meta marcada de saída, as horas iriam para ela sem ninguém ter decidido;
 * com "Sem meta" de saída, quase nada seria vinculado.
 */
const SEM_META = "sem-meta";

const ESCOLHA_A_META = "Escolha a meta do lançamento ou a opção “Sem meta (atividade avulsa)”.";

type MetasDoDia = ReturnType<typeof useMetasDoDia>;

/** A cancelada não recebe horas: o servidor recusa o vínculo. */
const recebeHoras = (m: Meta) => m.status !== "cancelada";

/**
 * A escolha que vale. Sem meta que possa receber horas — nenhuma registrada no
 * dia, todas canceladas, o dia já encerrado, ou a lista que não carregou —, não
 * há o que escolher, e o lançamento é avulso como era antes do vínculo.
 */
function escolhaEfetiva(valor: string, m: MetasDoDia): string {
  if (valor || m.carregando) return valor;
  return m.encerrado || m.erro || !m.metas.some(recebeHoras) ? SEM_META : "";
}

interface NovoForm {
  /** "" = não escolhida; SEM_META = avulsa; senão, o id da meta. */
  meta: string;
  descricao: string;
  tarefaId: string; // "" = sem tarefa; só vale com SEM_META
  cliente: string;
  categoria: string;
  tagsTexto: string; // "tag1, tag2"
}
const FORM_VAZIO: NovoForm = { meta: "", descricao: "", tarefaId: "", cliente: "", categoria: "", tagsTexto: "" };

/**
 * Os lançamentos de horas de UM dia, dentro de Metas do dia: registrar tempo
 * (cronômetro, hoje; lançamento manual, no dia da tela) e a lista do dia, com
 * edição, exclusão e retomada.
 *
 * Era a aba Lançamentos, com a semana inteira. Veio para o dia porque é nele
 * que as horas se explicam: ao lado das metas que elas cumprem e do horário
 * que elas formam. Os lançamentos, o cronômetro e as metas chegam do próprio
 * dia (as mesmas listas que ele usa), para as duas partes da tela nunca
 * dizerem coisas diferentes.
 *
 * O formulário é sempre de quem está logado: no dia de outra pessoa só a lista
 * aparece, sem edição.
 */
export function LancamentosDoDia({
  dia, meEmail, usuario, tarefas, nomeDe, entradas, recarregarEntradas, rodando, setRodando, metas, encerrado,
}: {
  /** O dia da tela: a lista é a dele, e o lançamento manual também. */
  dia: string;
  meEmail: string;
  /** De quem é o dia. */
  usuario: string;
  tarefas: Task[];
  nomeDe: (email: string) => string;
  /** Os lançamentos da semana do dia — os mesmos do horário e das horas das metas. */
  entradas: TimeEntry[];
  recarregarEntradas: () => Promise<void>;
  /** O cronômetro em andamento de quem está logado, o mesmo dos botões das metas. */
  rodando: TimeEntry | null;
  setRodando: (e: TimeEntry | null) => void;
  /** As metas do dia e se ele está encerrado — as da lista de metas. */
  metas: Meta[];
  encerrado: boolean;
}) {
  const souEuMesmo = usuario === meEmail;
  const hoje = ymdLocal(new Date());
  const ehHoje = dia === hoje;
  const semanaBase = useMemo(() => segundaDaSemana(new Date(`${dia}T12:00:00`)), [dia]);
  const semanaFim = useMemo(() => addDias(semanaBase, 7), [semanaBase]);

  const [form, setForm] = useState<NovoForm>(FORM_VAZIO);
  // Fora de hoje não há cronômetro: o lançamento é sempre manual, no dia da tela.
  const [modoManual, setModoManual] = useState(!ehHoje);
  const [horario, setHorario] = useState({ inicio: "", fim: "" });
  const manual = useMemo(() => ({ data: dia, ...horario }), [dia, horario]);
  const [agora, setAgora] = useState(new Date());
  const [processando, setProcessando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  /**
   * Qual FATIA está em edição — não qual lançamento.
   *
   * Um turno que vira a meia-noite aparece em dois cartões, e uma chave só com
   * o id montava o formulário nos dois: dois estados independentes, os mesmos
   * ids de DOM repetidos e o `autoFocus` roubando o cursor para o cartão que
   * não foi clicado. Dava para digitar num e salvar o outro, perdendo o texto.
   */
  const [editando, setEditando] = useState<{ id: string; dia: string } | null>(null);
  /* O lançamento em preparo (descrição, cliente, categoria) some ao sair. */
  const edicao = useEdicaoPendente();

  /**
   * As metas do formulário são as do dia da tela, que já estão carregadas ali
   * em cima. As de HOJE só são buscadas quando a tela mostra outro dia: é nelas
   * que "Retomar" põe as horas, porque o cronômetro corre hoje.
   */
  const metasDoForm: MetasDoDia = useMemo(
    () => ({ metas, encerrado, carregando: false, erro: null, recarregar: () => {} }),
    [metas, encerrado],
  );
  const metasDeHoje = useMetasDoDia(ehHoje ? "" : meEmail, hoje);
  const metasHoje = ehHoje ? metasDoForm : metasDeHoje;
  const escolha = escolhaEfetiva(form.meta, metasDoForm);
  const tarefaDaMeta = metasDoForm.metas.find((m) => m.id === escolha)?.tarefaId ?? "";
  /**
   * Cliente e categoria travados: vêm da tarefa da meta, ou da tarefa escolhida
   * na atividade avulsa. O motivo fica escrito sob a tarefa, e não só no
   * `title`: no toque não há hover, e o campo cinza aparecia sem explicação.
   */
  const travadoPor = tarefaDaMeta
    ? "Tarefa, cliente e categoria vêm da meta."
    : escolha === SEM_META && form.tarefaId ? "Cliente e categoria vêm da tarefa selecionada." : "";

  /**
   * Nomes das metas para a linha "Meta: …" da lista. A busca começa no dia do
   * lançamento vinculado mais antigo: o turno iniciado domingo à noite aparece
   * nesta semana, e a meta dele é a de domingo.
   */
  const ateMetas = ymdLocal(semanaFim);
  const desdeMetas = useMemo(() => {
    let d = ymdLocal(semanaBase);
    for (const e of entradas) {
      const dia = ymdLocal(new Date(e.inicio));
      if (e.metaId && dia < d) d = dia;
    }
    const limite = somarDias(ateMetas, -62); // o teto do período em GET /api/expediente
    return d < limite ? limite : d;
  }, [entradas, semanaBase, ateMetas]);
  const { dados: expedienteSemana, carregando: carregandoMetas, erro: erroMetas, recarregar: recarregarSemana } = useExpediente(desdeMetas, ateMetas, usuario);
  // As metas do dia por último: são as mais novas, e a descrição editada ali em cima vale na hora.
  const metaPorId = useMemo(
    () => new Map<string, Meta>([...expedienteSemana.metas, ...metasHoje.metas, ...metas].map((m) => [m.id, m])),
    [expedienteSemana.metas, metasHoje.metas, metas],
  );
  // Encerrar ou reabrir o dia muda o que pode ser excluído: a situação dos dias é buscada de novo.
  const encerradoAntes = useRef(encerrado);
  useEffect(() => {
    if (encerradoAntes.current === encerrado) return;
    encerradoAntes.current = encerrado;
    recarregarSemana();
  }, [encerrado, recarregarSemana]);
  /** Descrição da meta do lançamento; null = vinculado a uma meta que já não existe. */
  /**
   * O dia (yyyy-mm-dd) da meta do lançamento, quando esse dia está encerrado:
   * o servidor recusa excluir o lançamento, e o X não deve ser oferecido. Na
   * meta de vários dias vale o último dia, como no servidor.
   */
  function diaEncerradoDoLancamento(e: TimeEntry): string | null {
    if (!e.metaId) return null;
    const m = metaPorId.get(e.metaId);
    if (!m) return null;
    const fim = fimDaMeta(m);
    const d = expedienteSemana.dias.find((x) => x.dia === fim && x.usuarioEmail === m.usuarioEmail);
    return estaEncerrado(d) ? fim : null;
  }

  function metaDoLancamento(e: TimeEntry): string | null | undefined {
    if (!e.metaId) return undefined;
    const m = metaPorId.get(e.metaId);
    if (m) return m.descricao;
    return carregandoMetas || erroMetas ? undefined : null;
  }

  // relógio do cronômetro ao vivo
  useEffect(() => {
    if (!rodando) return;
    const t = setInterval(() => setAgora(new Date()), 1000);
    return () => clearInterval(t);
  }, [rodando]);

  /**
   * Tarefas separadas em "minhas" (atribuídas a mim) e o resto. A verificada
   * fica de fora: não faz sentido lançar hora nova em algo já encerrado. A
   * entregue fica, marcada e no fim — ainda pode receber horas de ajuste.
   */
  const { minhas, outras } = useMemo(() => tarefasParaLancamento(tarefas, meEmail), [tarefas, meEmail]);

  /** Tarefas que podem receber lançamento (mesma regra do seletor principal). */
  const tarefasAtivas = useMemo(() => [...minhas, ...outras], [minhas, outras]);

  /** Prévia do lançamento manual: duração e se vira o dia. */
  const previaManual = useMemo(() => {
    if (!manual.inicio || !manual.fim) return null;
    const p = montarPeriodo(manual.data, manual.inicio, manual.fim);
    if (!p) return null;
    return { ...p, min: Math.round((p.fim.getTime() - p.inicio.getTime()) / 60000) };
  }, [manual]);

  /**
   * Cliente/categoria de uma tarefa. Tarefas antigas podem não ter esses
   * campos no registro — `?? ""` porque o tipo promete string mas o dado real
   * nem sempre cumpre. Retorna null para "avulso" (id vazio).
   */
  function dadosDaTarefa(tarefaId: string): { cliente: string; categoria: string } | null {
    const t = tarefas.find((x) => x.id === tarefaId);
    return t ? { cliente: t.cliente ?? "", categoria: t.categoria ?? "" } : null;
  }

  function setTarefaId(tarefaId: string) {
    const t = dadosDaTarefa(tarefaId);
    setForm((f) => ({ ...f, tarefaId, cliente: t ? t.cliente : f.cliente, categoria: t ? t.categoria : f.categoria }));
  }

  function tituloDaTarefa(id: string): string {
    return tarefas.find((t) => t.id === id)?.titulo ?? "(tarefa não encontrada)";
  }

  /**
   * A meta escolhida preenche a descrição e, quando tem tarefa, a tarefa, o
   * cliente e a categoria dela. A descrição só é trocada se estiver vazia ou
   * ainda for a da meta anterior — o texto que a pessoa digitou não se perde —,
   * e o que veio de uma escolha anterior sai junto com ela.
   */
  function trocarMetaDoForm(f: NovoForm, valor: string): NovoForm {
    const anterior = metasDoForm.metas.find((m) => m.id === f.meta);
    const nova = metasDoForm.metas.find((m) => m.id === valor);
    const daAnterior = Boolean(anterior) && f.descricao === anterior!.descricao;
    const descricao = nova && (!f.descricao.trim() || daAnterior) ? nova.descricao : daAnterior ? "" : f.descricao;
    const herdados = anterior?.tarefaId || f.tarefaId ? { cliente: "", categoria: "" } : { cliente: f.cliente, categoria: f.categoria };
    const daTarefa = nova?.tarefaId ? (dadosDaTarefa(nova.tarefaId) ?? { cliente: "", categoria: "" }) : herdados;
    return { ...f, meta: valor, descricao, tarefaId: "", ...daTarefa };
  }

  function escolherMeta(valor: string) {
    edicao.marcarEditado();
    setForm((f) => trocarMetaDoForm(f, valor));
  }

  /** Com meta, a tarefa vem dela no servidor — a da tela nem é enviada. */
  function payloadBase() {
    const base = {
      descricao: (form.descricao || "").trim(),
      cliente: (form.cliente || "").trim(),
      categoria: (form.categoria || "").trim(),
      tags: (form.tagsTexto || "").split(",").map((t) => t.trim()).filter(Boolean),
    };
    return escolha === SEM_META ? { ...base, tarefaId: form.tarefaId || undefined } : { ...base, metaId: escolha };
  }

  async function iniciar() {
    if (!escolha) { setErro(ESCOLHA_A_META); return; }
    setProcessando(true);
    setErro(null);
    try {
      const res = await fetch("/api/tracker", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payloadBase()),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao iniciar.");
      setRodando(data.entrada);
      edicao.marcarSalvo();
      setForm(FORM_VAZIO);
      await recarregarEntradas();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao iniciar o cronômetro.");
    } finally {
      setProcessando(false);
    }
  }

  async function parar() {
    if (!rodando) return;
    setProcessando(true);
    setErro(null);
    try {
      const res = await fetch(`/api/tracker/${rodando.id}/parar`, { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao parar.");
      setRodando(null);
      await recarregarEntradas();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao parar o cronômetro.");
    } finally {
      setProcessando(false);
    }
  }

  async function adicionarManual(e: React.FormEvent) {
    e.preventDefault();
    setErro(null);
    if (!escolha) { setErro(ESCOLHA_A_META); return; }
    if (!manual.inicio || !manual.fim) { setErro("Informe início e fim."); return; }
    const periodo = montarPeriodo(manual.data, manual.inicio, manual.fim);
    if (!periodo) { setErro("Data ou horário inválido."); return; }
    const inicio = periodo.inicio.toISOString();
    const fim = periodo.fim.toISOString();
    try {
      const res = await fetch("/api/tracker", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...payloadBase(), inicio, fim }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao lançar.");
      edicao.marcarSalvo();
      setForm(FORM_VAZIO);
      setHorario({ inicio: "", fim: "" });
      setModoManual(!ehHoje);
      await recarregarEntradas();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao lançar manualmente.");
    }
  }

  async function excluir(id: string) {
    if (!confirm("Excluir este lançamento?")) return;
    try {
      const res = await fetch(`/api/tracker/${id}`, { method: "DELETE" });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error ?? "Falha ao excluir."); }
      await recarregarEntradas();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao excluir.");
    }
  }

  /**
   * Devolve a recusa do servidor, ou null se gravou. A mensagem vai para o
   * próprio formulário: no alerta do topo da aba, com o cartão do dia rolado
   * para baixo no celular, o Salvar parecia não ter feito nada.
   */
  async function salvarEdicao(id: string, patch: Partial<TimeEntry>): Promise<string | null> {
    try {
      const res = await fetch(`/api/tracker/${id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) return data.error ?? "Falha ao salvar.";
      await recarregarEntradas();
      setEditando(null);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : "Erro ao salvar edição.";
    }
  }

  /**
   * Retoma uma atividade: repopula o formulário e já inicia o cronômetro. As
   * horas vão para a meta de hoje que continua a do lançamento (ver
   * `metaParaRetomar`); sem ela — ou com o dia de hoje já encerrado —, a
   * atividade volta sem meta e com a mesma tarefa.
   */
  async function retomar(e: TimeEntry) {
    setProcessando(true);
    setErro(null);
    const meta = metasHoje.encerrado ? undefined : metaParaRetomar(e.metaId, metasHoje.metas.filter(recebeHoras));
    try {
      const res = await fetch("/api/tracker", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          meta
            ? {
                // Meta com tarefa: cliente e categoria vazios, e o servidor os tira da tarefa dela.
                metaId: meta.id, descricao: e.descricao || meta.descricao, cliente: meta.tarefaId ? "" : e.cliente,
                categoria: meta.tarefaId ? "" : e.categoria, tags: e.tags,
              }
            : { descricao: e.descricao, tarefaId: e.tarefaId, cliente: e.cliente, categoria: e.categoria, tags: e.tags },
        ),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao retomar.");
      setRodando(data.entrada);
      await recarregarEntradas();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Erro ao retomar a atividade.");
    } finally {
      setProcessando(false);
    }
  }

  /**
   * Agrupamento por dia local, mais recente primeiro.
   *
   * O dia sai das FATIAS do lançamento, não do instante de início: quem
   * trabalha das 22:00 às 02:00 entrega duas horas para cada dia, e o turno
   * aparece nos dois cartões. Antes o lançamento inteiro caía na véspera — o
   * dia da madrugada ficava zerado, e às vezes nem existia na lista.
   *
   * Os lançamentos são os da semana do dia (inclusive quem começou na véspera
   * e invadiu o dia): só as fatias do dia da tela entram na lista.
   */
  const itens = useMemo(() => {
    const doDia: { entrada: TimeEntry; fatia: Fatia }[] = [];
    for (const e of entradas) {
      for (const fatia of fatiarPorDia(e, agora)) {
        if (fatia.dia === dia) doDia.push({ entrada: e, fatia });
      }
    }
    return doDia.sort((a, b) => b.fatia.inicio.getTime() - a.fatia.inicio.getTime());
  }, [entradas, agora, dia]);
  const totalMin = itens.reduce((soma, it) => soma + it.fatia.min, 0);

  // Dia que ainda não chegou: não há horas a lançar nem a listar.
  if (dia > hoje) return null;

  return (
    <div className="space-y-6" id="lancamentos-do-dia">
      {erro && <Alert tone="red">{erro}</Alert>}

      {/* Cronômetro / lançamento manual — sempre do usuário logado */}
      {souEuMesmo && (
      <SectionCard
        title="Registrar tempo"
        subtitle={ehHoje ? undefined : `Lançamento manual em ${rotuloDia(dia).toLowerCase()}. O cronômetro só corre no dia de hoje.`}
      >
        {rodando && (
          <div className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gta-indigo/30 bg-indigo-50/60 p-3 dark:border-indigo-500/30 dark:bg-indigo-900/20 ${ehHoje ? "" : "mb-4"}`}>
            <div className="min-w-0">
              <div className="truncate font-medium text-gta-navy dark:text-slate-100">{rodando.descricao || "(sem descrição)"}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                {rodando.cliente && <span>{rodando.cliente}</span>}
                {rodando.categoria && <span>· {rodando.categoria}</span>}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="font-mono text-lg font-semibold tabular-nums text-gta-navy dark:text-slate-100">
                {formatarHMS(Math.floor((agora.getTime() - new Date(rodando.inicio).getTime()) / 1000))}
              </span>
              <button type="button" className="btn-danger" onClick={parar} disabled={processando}>
                <Pause className="h-4 w-4" aria-hidden /> Parar
              </button>
            </div>
          </div>
        )}
        {/* Hoje, com o cronômetro correndo, o cartão dele toma o lugar do
            formulário. Em outro dia o lançamento manual continua à mão: é para
            isso que a pessoa abriu aquele dia. */}
        {(!rodando || !ehHoje) && (
          <>
            {/* Todo campo tem rótulo visível — sem depender só de placeholder. */}
            <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-6">
              <div className="sm:col-span-3">
                <CampoMeta id="tracker-meta" dia={dia} hoje={hoje} valor={escolha} metasDia={metasDoForm} onEscolher={escolherMeta} />
              </div>
              <div className="sm:col-span-3">
                <label className="field-label" htmlFor="tracker-descricao">Descrição</label>
                <input
                  id="tracker-descricao"
                  className="field-input"
                  placeholder="Em que você está trabalhando?"
                  value={form.descricao}
                  onChange={(e) => { edicao.marcarEditado(); setForm((f) => ({ ...f, descricao: e.target.value })); }}
                />
              </div>
              {/* A tarefa só é escolhida na atividade avulsa: com meta, ela vem
                  da meta, e a meta sem tarefa não tem o que mostrar aqui. */}
              {tarefaDaMeta ? (
                <div className="sm:col-span-6">
                  <label className="field-label" htmlFor="tracker-tarefa">Tarefa</label>
                  <input
                    id="tracker-tarefa"
                    className="field-input bg-slate-50 dark:bg-slate-900/50"
                    value={tituloDaTarefa(tarefaDaMeta)}
                    readOnly
                    aria-describedby="tracker-origem"
                  />
                  <p id="tracker-origem" className="mt-1 hint">{travadoPor}</p>
                </div>
              ) : escolha === SEM_META && (
                <div className="sm:col-span-6">
                  <label className="field-label" htmlFor="tracker-tarefa">Tarefa (opcional)</label>
                  <select id="tracker-tarefa" className="field-input" value={form.tarefaId} onChange={(e) => setTarefaId(e.target.value)}>
                    <option value="">Sem tarefa</option>
                    {minhas.length > 0 && (
                      <optgroup label="Minhas tarefas">
                        {minhas.map((t) => <option key={t.id} value={t.id}>{rotuloParaLancamento(t)}</option>)}
                      </optgroup>
                    )}
                    {outras.length > 0 && (
                      <optgroup label="Outras tarefas da equipe">
                        {outras.map((t) => <option key={t.id} value={t.id}>{rotuloParaLancamento(t)}</option>)}
                      </optgroup>
                    )}
                  </select>
                  {travadoPor && <p id="tracker-origem" className="mt-1 hint">{travadoPor}</p>}
                </div>
              )}
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="tracker-cliente">Cliente</label>
                {travadoPor ? (
                  <input
                    id="tracker-cliente"
                    className="field-input bg-slate-50 dark:bg-slate-900/50"
                    value={form.cliente}
                    placeholder="(a tarefa não tem cliente)"
                    readOnly
                    aria-describedby="tracker-origem"
                  />
                ) : (
                  <ClienteInput id="tracker-cliente" placeholder="Nome do cliente" value={form.cliente} onNome={(v) => { edicao.marcarEditado(); setForm((f) => ({ ...f, cliente: v })); }} />
                )}
              </div>
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="tracker-categoria">Categoria</label>
                {travadoPor ? (
                  <input
                    id="tracker-categoria"
                    className="field-input bg-slate-50 dark:bg-slate-900/50"
                    value={form.categoria}
                    placeholder="(a tarefa não tem categoria)"
                    readOnly
                    aria-describedby="tracker-origem"
                  />
                ) : (
                  <>
                    <Combobox id="tracker-categoria" placeholder="Ex.: Projetos" value={form.categoria} onChange={(v) => { edicao.marcarEditado(); setForm((f) => ({ ...f, categoria: v })); }} options={CATEGORIAS_PADRAO_TAREFA} rotuloNovo="Nova categoria: “{v}”" />
                  </>
                )}
              </div>
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="tracker-tags">Tags</label>
                <input id="tracker-tags" className="field-input" placeholder="Separadas por vírgula" value={form.tagsTexto} onChange={(e) => setForm((f) => ({ ...f, tagsTexto: e.target.value }))} />
              </div>
            </div>
            {ehHoje && (
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
                <button type="button" className="btn-secondary" onClick={() => setModoManual((v) => !v)}>
                  {modoManual ? "Cancelar lançamento manual" : "Lançar manualmente"}
                </button>
                {!modoManual && (
                  <button type="button" className="btn-primary" onClick={iniciar} disabled={processando || (!escolha && metasDoForm.carregando)}>
                    <Play className="h-4 w-4" aria-hidden /> Iniciar
                  </button>
                )}
              </div>
            )}
            {modoManual && (
              <form onSubmit={adicionarManual} className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-3 dark:bg-slate-900/50">
                <div>
                  <label className="field-label" htmlFor="tracker-inicio">Início</label>
                  <input id="tracker-inicio" type="time" className="field-input" value={manual.inicio} onChange={(e) => setHorario((m) => ({ ...m, inicio: e.target.value }))} required />
                </div>
                <div>
                  <label className="field-label" htmlFor="tracker-fim">Fim</label>
                  <input id="tracker-fim" type="time" className="field-input" value={manual.fim} onChange={(e) => setHorario((m) => ({ ...m, fim: e.target.value }))} required />
                </div>
                <div className="col-span-2 flex items-end sm:col-span-1">
                  <button type="submit" className="btn-primary w-full" disabled={!escolha && metasDoForm.carregando}>Adicionar</button>
                </div>
                {/* Mostra o que foi entendido ANTES de salvar — principalmente
                    quando o turno vira a meia-noite, para um erro de digitação
                    não virar um lançamento de 20h sem ninguém perceber. */}
                {previaManual && (
                  <p className={`col-span-2 text-xs sm:col-span-3 ${previaManual.viraDia ? "text-amber-700 dark:text-amber-300" : "text-slate-600 dark:text-slate-400"}`}>
                    {previaManual.viraDia
                      ? `Encerra no dia seguinte (${fmtCurta(previaManual.fim)}) — duração de ${formatarDuracao(previaManual.min)}.`
                      : `Duração: ${formatarDuracao(previaManual.min)}.`}
                  </p>
                )}
              </form>
            )}
          </>
        )}
      </SectionCard>
      )}

      <SectionCard
        title="Lançamentos do dia"
        actions={itens.length > 0 ? <span className="text-sm font-medium text-slate-600 dark:text-slate-400">{formatarDuracao(totalMin)}</span> : undefined}
      >
        {itens.length === 0 ? (
          <p className="hint">Nenhum lançamento neste dia.</p>
        ) : (
                <div className="space-y-2">
                  {itens.map(({ entrada: it, fatia }) => (
                    <LinhaLancamento
                      key={it.id}
                      entrada={it}
                      fatia={fatia}
                      agora={agora}
                      podeEditar={souEuMesmo}
                      editando={editando?.id === it.id && editando.dia === dia}
                      onEditar={() => setEditando({ id: it.id, dia })}
                      onCancelar={() => setEditando(null)}
                      onSalvar={(patch) => salvarEdicao(it.id, patch)}
                      onExcluir={() => excluir(it.id)}
                      onRetomar={() => retomar(it)}
                      // Retomar escolhe a meta de hoje: espera a lista delas
                      // chegar. Se ela falhou, o lançamento com meta não é
                      // retomado — sairia avulso em silêncio, fora das metas.
                      podeRetomar={souEuMesmo && !rodando && !metasHoje.carregando && (!it.metaId || !metasHoje.erro)}
                      nomeDe={nomeDe}
                      // A lista é sempre de uma pessoa só — a do dia —, e o nome dela já está no topo da tela.
                      mostrarUsuario={false}
                      meta={metaDoLancamento(it)}
                      diaEncerrado={diaEncerradoDoLancamento(it)}
                      hoje={hoje}
                      tarefas={tarefasAtivas}
                      grupos={{ minhas, outras }}
                      tituloDaTarefa={tituloDaTarefa}
                      onEscolherTarefa={dadosDaTarefa}
                    />
                  ))}
                </div>
        )}
      </SectionCard>
    </div>
  );
}

/** "14:30" a partir de um ISO — para preencher <input type="time">. */
function hhmmLocal(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Monta o instante a partir de data + hora do formulário, preservando os
 * SEGUNDOS do original quando o minuto não foi mexido.
 *
 * O campo só edita hora e minuto. Zerar os segundos fazia um lançamento de
 * 14:30:05 a 14:30:40 virar dois instantes idênticos: qualquer edição dele —
 * até a de um campo de texto — passava a ser recusada com "o fim precisa vir
 * depois do início", sem que houvesse nada de errado com o horário.
 *
 * Devolve null quando a data ou a hora não formam um instante válido.
 */
function comSegundosDe(original: string | undefined, ymd: string, hhmm: string): Date | null {
  const d = new Date(`${ymd}T${hhmm}`);
  if (Number.isNaN(d.getTime())) return null;
  if (!original) return d;
  const antes = new Date(original);
  if (!Number.isNaN(antes.getTime()) && ymdLocal(antes) === ymd && hhmmLocal(original) === hhmm) {
    d.setSeconds(antes.getSeconds(), antes.getMilliseconds());
  }
  return d;
}

function LinhaLancamento({
  entrada, fatia, agora, podeEditar, editando, onEditar, onCancelar, onSalvar, onExcluir, onRetomar, podeRetomar, nomeDe, mostrarUsuario, meta, hoje,
  tarefas, grupos, tituloDaTarefa, onEscolherTarefa, diaEncerrado,
}: {
  entrada: TimeEntry;
  /** O pedaço deste lançamento que pertence ao dia do cartão. */
  fatia: Fatia;
  agora: Date;
  podeEditar: boolean;
  editando: boolean;
  onEditar: () => void;
  onCancelar: () => void;
  /** A recusa do servidor, ou null se gravou. */
  onSalvar: (patch: Partial<TimeEntry>) => Promise<string | null>;
  onExcluir: () => void;
  onRetomar: () => void;
  podeRetomar: boolean;
  nomeDe: (email: string) => string;
  mostrarUsuario: boolean;
  /** Descrição da meta vinculada; null = a meta já não existe; ausente = sem meta. */
  meta: string | null | undefined;
  /** Dia encerrado da meta deste lançamento (o servidor recusa excluí-lo), ou null. */
  diaEncerrado: string | null;
  hoje: string;
  tarefas: Task[];
  /** As mesmas tarefas, em "minhas" e "outras", para a edição mostrar os grupos do formulário principal. */
  grupos: { minhas: Task[]; outras: Task[] };
  tituloDaTarefa: (id: string) => string;
  onEscolherTarefa: (id: string) => { cliente: string; categoria: string } | null;
}) {
  const hora = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  /**
   * Um turno que vira a meia-noite aparece nos dois cartões, cada um com a sua
   * parte. Esta frase é o que impede a leitura de "dois lançamentos": diz de
   * onde a onde o turno foi e quanto durou por inteiro.
   */
  const turno = fatia.atravessa
    ? `Turno de ${fmtCurta(new Date(entrada.inicio))} ${hora(new Date(entrada.inicio))} a ` +
      (entrada.fim ? `${fmtCurta(new Date(entrada.fim))} ${hora(new Date(entrada.fim))}` : "agora") +
      ` · ${formatarDuracao(duracaoMin(entrada, agora))} no total`
    : null;

  if (editando) {
    return (
      <EdicaoLancamento
        grupos={grupos}
        entrada={entrada}
        hoje={hoje}
        tarefas={tarefas}
        tituloDaTarefa={tituloDaTarefa}
        onEscolherTarefa={onEscolherTarefa}
        onSalvar={onSalvar}
        onCancelar={onCancelar}
      />
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md px-1 py-1.5 hover:bg-slate-50 dark:hover:bg-slate-900/30">
      <div className="min-w-0 flex-1">
        <button
          type="button"
          className="toque text-left font-medium text-gta-navy hover:text-gta-indigo disabled:cursor-default disabled:hover:text-gta-navy dark:text-slate-100"
          onClick={podeEditar ? onEditar : undefined}
          disabled={!podeEditar}
        >
          {entrada.descricao || "(sem descrição)"}
        </button>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
          {/* O ponto separa, não abre: sem o nome da pessoa, a linha começava com "· Cliente". */}
          {[mostrarUsuario ? nomeDe(entrada.usuarioEmail) : "", entrada.cliente, entrada.categoria].filter(Boolean).map((texto, i) => (
            <span key={i} className={i === 0 && mostrarUsuario ? "font-medium" : undefined}>{i > 0 ? "· " : ""}{texto}</span>
          ))}
          {entrada.tags.map((t) => <Badge key={t} tone="slate">{t}</Badge>)}
        </div>
        {meta !== undefined && <p className="mt-0.5 hint">{meta === null ? "Meta excluída" : `Meta: ${meta}`}</p>}
        {turno && <p className="mt-0.5 hint">{turno}</p>}
        {podeEditar && diaEncerrado && (
          <p className="mt-0.5 hint">
            Expediente de {diaEncerrado.slice(8, 10)}/{diaEncerrado.slice(5, 7)} encerrado: reabra-o para excluir este lançamento.
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="hidden text-xs tabular-nums text-slate-600 sm:inline dark:text-slate-400">
          {hora(fatia.inicio)}{entrada.fim || fatia.atravessa ? `–${hora(fatia.fim)}` : ""}
        </span>
        <span className="text-sm font-medium tabular-nums text-slate-600 dark:text-slate-300">{formatarDuracao(fatia.min)}</span>
        {podeRetomar && (
          <button type="button" className="icon-btn hover:!bg-indigo-50 hover:!text-gta-indigo dark:text-indigo-300 dark:hover:!bg-indigo-900/20" onClick={onRetomar} aria-label="Retomar esta atividade" title="Retomar esta atividade">
            <Play className="h-4 w-4" aria-hidden />
          </button>
        )}
        {podeEditar && !diaEncerrado && (
          <button type="button" className="icon-btn" onClick={onExcluir} aria-label="Excluir lançamento">
            <X className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * Edição completa de um lançamento — todos os campos, não só a descrição:
 * meta, tarefa (com cliente/categoria herdados), cliente, categoria, tags, e o
 * horário (data + início + fim).
 *
 * As metas oferecidas são as do dia do INÍCIO, que é o dia que o servidor
 * confere. Só aparece para o próprio dono: a lista não abre a edição do
 * lançamento de outra pessoa.
 */
function EdicaoLancamento({
  entrada, hoje, tarefas, grupos, tituloDaTarefa, onEscolherTarefa, onSalvar, onCancelar,
}: {
  entrada: TimeEntry;
  hoje: string;
  tarefas: Task[];
  grupos: { minhas: Task[]; outras: Task[] };
  tituloDaTarefa: (id: string) => string;
  onEscolherTarefa: (id: string) => { cliente: string; categoria: string } | null;
  onSalvar: (patch: Partial<TimeEntry>) => Promise<string | null>;
  onCancelar: () => void;
}) {
  const diaOriginal = ymdLocal(new Date(entrada.inicio));
  const [meta, setMeta] = useState(entrada.metaId ?? SEM_META);
  const [descricao, setDescricao] = useState(entrada.descricao);
  const [tarefaId, setTarefaId] = useState(entrada.tarefaId ?? "");
  const [cliente, setCliente] = useState(entrada.cliente);
  const [categoria, setCategoria] = useState(entrada.categoria);
  const [tagsTexto, setTagsTexto] = useState(entrada.tags.join(", "));
  const [data, setData] = useState(diaOriginal);
  const [inicio, setInicio] = useState(hhmmLocal(entrada.inicio));
  // Lançamento em andamento não tem fim — o campo fica vazio e opcional.
  const [fim, setFim] = useState(entrada.fim ? hhmmLocal(entrada.fim) : "");
  /**
   * A data do fim é um campo, não uma dedução.
   *
   * Antes ela era reconstruída de "fim menor que início ⇒ dia seguinte", e um
   * cronômetro esquecido por 26 h encolhia para 2 h só de ser aberto e salvo
   * sem alterar nada: a regra não tem como representar mais de uma virada.
   */
  const [dataFim, setDataFim] = useState(entrada.fim ? ymdLocal(new Date(entrada.fim)) : "");
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  const metasDia = useMetasDoDia(entrada.usuarioEmail, data);
  const escolha = escolhaEfetiva(meta, metasDia);
  const metaEscolhida = metasDia.metas.find((m) => m.id === escolha);
  // Enquanto a lista carrega — ou se a meta gravada sumiu —, a tarefa gravada
  // continua travada: o vínculo intacto não troca de tarefa no servidor.
  const tarefaDaMeta = metaEscolhida ? metaEscolhida.tarefaId : escolha === entrada.metaId ? (entrada.tarefaId ?? "") : "";
  /**
   * Com o dia da meta encerrado, as horas dela não mudam sem reabri-lo, e o
   * servidor recusaria qualquer horário novo. Só vale na data original: é dela
   * que `metasDia` fala, e a pessoa que já trocou a data não fica presa nela.
   */
  const horarioTravado = Boolean(entrada.metaId) && data === diaOriginal && metasDia.encerrado;
  const travado = "bg-slate-50 dark:bg-slate-900/50";

  /**
   * Mesma regra do formulário de registrar tempo: a descrição digitada não se
   * perde, e o que veio de uma escolha anterior sai junto com ela. "Sem meta"
   * volta à tarefa que o lançamento já tinha, com o cliente e a categoria
   * gravados com ela — é o que o servidor faz ao desvincular.
   */
  function trocarMeta(v: string) {
    const anterior = metasDia.metas.find((m) => m.id === meta);
    const nova = metasDia.metas.find((m) => m.id === v);
    setMeta(v);
    const daAnterior = Boolean(anterior) && descricao === anterior!.descricao;
    if (nova && (!descricao.trim() || daAnterior)) setDescricao(nova.descricao);
    else if (!nova && daAnterior) setDescricao(entrada.descricao);

    const tarefaNova = nova ? nova.tarefaId : (entrada.tarefaId ?? "");
    setTarefaId(tarefaNova);
    if (!nova && entrada.tarefaId) {
      setCliente(entrada.cliente);
      setCategoria(entrada.categoria);
    } else if (tarefaNova) {
      const t = onEscolherTarefa(tarefaNova);
      setCliente(t?.cliente ?? "");
      setCategoria(t?.categoria ?? "");
    } else if (tarefaId) {
      // Ficou sem tarefa, e o cliente e a categoria eram os da anterior: voltam
      // os digitados no próprio lançamento, se ele não tinha tarefa.
      setCliente(entrada.tarefaId ? "" : entrada.cliente);
      setCategoria(entrada.tarefaId ? "" : entrada.categoria);
    }
  }

  function trocarTarefa(id: string) {
    setTarefaId(id);
    const t = onEscolherTarefa(id);
    if (t) { setCliente(t.cliente); setCategoria(t.categoria); }
  }

  /**
   * Mover a data do início arrasta a do fim junto, preservando o intervalo.
   *
   * O deslocamento é medido contra a última data VÁLIDA, e não contra o estado
   * atual: um `<input type="date">` reporta "" enquanto está sendo digitado, e
   * medir contra o vazio fazia o passo se perder — a data do início andava
   * sozinha e a do fim ficava para trás, esticando um turno de 4 h para 28 h.
   */
  const ultimaData = useRef(data);
  function trocarData(nova: string) {
    const anterior = new Date(`${ultimaData.current}T00:00:00`);
    const proxima = new Date(`${nova}T00:00:00`);
    if (dataFim && !Number.isNaN(anterior.getTime()) && !Number.isNaN(proxima.getTime())) {
      const dias = Math.round((proxima.getTime() - anterior.getTime()) / 86400000);
      if (dias !== 0) setDataFim(ymdLocal(addDias(new Date(`${dataFim}T00:00:00`), dias)));
    }
    // A meta é do dia do início: outro dia, outras metas. "Sem meta" continua
    // valendo. Só a data completa conta, e não as intermediárias da digitação;
    // e voltar ao dia original devolve a meta gravada — no dia encerrado, o
    // campo travado mostrava "Sem meta" e não havia como repô-la.
    if (ehYmdReal(nova)) {
      if (nova === diaOriginal) setMeta(entrada.metaId ?? SEM_META);
      else if (nova !== ultimaData.current && meta !== SEM_META) setMeta("");
    }
    if (nova) ultimaData.current = nova;
    setData(nova);
  }

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (salvando) return;
    setErro(null);
    if (!escolha) { setErro(ESCOLHA_A_META); return; }
    const novoInicio = comSegundosDe(entrada.inicio, data, inicio);
    if (!novoInicio) { setErro("Horário de início inválido."); return; }
    // Reabrir um lançamento encerrado não é o que este formulário faz — e o
    // patch sem `fim` era entendido pelo servidor como "não altera", então a
    // ação sumia em silêncio (ou, junto com um início novo, gravava fim antes
    // do início e zerava a duração).
    if (entrada.fim && !fim) {
      setErro("Um lançamento encerrado não volta a ficar em andamento. Para seguir trabalhando nele, use Retomar.");
      return;
    }
    let novoFim: Date | null = null;
    if (fim) {
      novoFim = comSegundosDe(entrada.fim, dataFim || data, fim);
      if (!novoFim) { setErro("Horário de fim inválido."); return; }
      if (novoFim <= novoInicio) {
        setErro("O fim precisa vir depois do início. Se o turno virou a meia-noite, avance a data do fim.");
        return;
      }
    }
    const metaId = escolha === SEM_META ? "" : escolha;
    setSalvando(true);
    const recusa = await onSalvar({
      descricao: descricao.trim(),
      // "" desvincula a tarefa (contrato LIMPAR do store). Com meta, vale a dela.
      tarefaId: (escolha === SEM_META ? tarefaId : tarefaDaMeta) || "",
      // Só quando muda: "" desvincula, e o vínculo intacto não é reenviado.
      ...(metaId !== (entrada.metaId ?? "") ? { metaId } : {}),
      cliente: cliente.trim(),
      categoria: categoria.trim(),
      tags: tagsTexto.split(",").map((t) => t.trim()).filter(Boolean),
      inicio: novoInicio.toISOString(),
      ...(novoFim ? { fim: novoFim.toISOString() } : {}),
    });
    // Gravado, o formulário fecha; recusado, a mensagem fica aqui, junto do Salvar.
    if (recusa) {
      setErro(recusa);
      setSalvando(false);
    }
  }

  const id = (campo: string) => `edit-${entrada.id}-${campo}`;

  return (
    <form onSubmit={salvar} className="rounded-md border border-gta-indigo/30 bg-indigo-50/40 p-3 dark:border-indigo-500/30 dark:bg-indigo-900/10">
      <div className="grid grid-cols-1 gap-x-3 gap-y-3 sm:grid-cols-6">
        <div className="sm:col-span-3">
          <CampoMeta id={id("meta")} dia={data} hoje={hoje} valor={escolha} metasDia={metasDia} vinculada={entrada.metaId} onEscolher={trocarMeta} />
        </div>
        <div className="sm:col-span-3">
          <label className="field-label" htmlFor={id("desc")}>Descrição</label>
          <input id={id("desc")} className="field-input" value={descricao} onChange={(e) => setDescricao(e.target.value)} autoFocus />
        </div>
        {tarefaDaMeta ? (
          <div className="sm:col-span-6">
            <label className="field-label" htmlFor={id("tarefa")}>Tarefa</label>
            <input id={id("tarefa")} className={`field-input ${travado}`} value={tituloDaTarefa(tarefaDaMeta)} readOnly aria-describedby={id("origem")} />
            <p id={id("origem")} className="mt-1 hint">Tarefa, cliente e categoria vêm da meta.</p>
          </div>
        ) : escolha === SEM_META && (
          <div className="sm:col-span-6">
            <label className="field-label" htmlFor={id("tarefa")}>Tarefa (opcional)</label>
            <select id={id("tarefa")} className="field-input" value={tarefaId} onChange={(e) => trocarTarefa(e.target.value)}>
              <option value="">Sem tarefa</option>
              {/* A tarefa gravada pode ter sido verificada (ou excluída) e saído da
                  lista: sem esta opção o seletor mostrava "Sem tarefa" e o Salvar
                  regravava o vínculo antigo, ao contrário do que a tela dizia. */}
              {tarefaId && !tarefas.some((t) => t.id === tarefaId) && (
                <option value={tarefaId}>{tituloDaTarefa(tarefaId)} (fora das tarefas abertas)</option>
              )}
              {grupos.minhas.length > 0 && (
                <optgroup label="Minhas tarefas">
                  {grupos.minhas.map((t) => <option key={t.id} value={t.id}>{rotuloParaLancamento(t)}</option>)}
                </optgroup>
              )}
              {grupos.outras.length > 0 && (
                <optgroup label="Outras tarefas da equipe">
                  {grupos.outras.map((t) => <option key={t.id} value={t.id}>{rotuloParaLancamento(t)}</option>)}
                </optgroup>
              )}
            </select>
          </div>
        )}
        <div className="sm:col-span-3">
          <label className="field-label" htmlFor={id("cliente")}>Cliente</label>
          {tarefaDaMeta ? (
            <input id={id("cliente")} className={`field-input ${travado}`} value={cliente} placeholder="(a tarefa não tem cliente)" readOnly aria-describedby={id("origem")} />
          ) : (
            <input id={id("cliente")} className="field-input" value={cliente} onChange={(e) => setCliente(e.target.value)} />
          )}
        </div>
        <div className="sm:col-span-3">
          <label className="field-label" htmlFor={id("categoria")}>Categoria</label>
          {tarefaDaMeta ? (
            <input id={id("categoria")} className={`field-input ${travado}`} value={categoria} placeholder="(a tarefa não tem categoria)" readOnly aria-describedby={id("origem")} />
          ) : (
            <input id={id("categoria")} className="field-input" value={categoria} onChange={(e) => setCategoria(e.target.value)} />
          )}
        </div>
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor={id("data")}>Data do início</label>
          <input
            id={id("data")} type="date" className={`field-input ${horarioTravado ? travado : ""}`} value={data}
            onChange={(e) => trocarData(e.target.value)} readOnly={horarioTravado} required
          />
        </div>
        <div className="sm:col-span-1">
          <label className="field-label" htmlFor={id("inicio")}>Início</label>
          <input
            id={id("inicio")} type="time" className={`field-input ${horarioTravado ? travado : ""}`} value={inicio}
            onChange={(e) => setInicio(e.target.value)} readOnly={horarioTravado} required
          />
        </div>
        {/* Só faz sentido perguntar a data do fim quando existe um fim. */}
        {fim && (
          <div className="sm:col-span-2">
            <label className="field-label" htmlFor={id("data-fim")}>Data do fim</label>
            <input
              id={id("data-fim")} type="date" className={`field-input ${horarioTravado ? travado : ""}`} value={dataFim || data}
              onChange={(e) => setDataFim(e.target.value)} readOnly={horarioTravado}
            />
          </div>
        )}
        <div className="sm:col-span-1">
          <label className="field-label" htmlFor={id("fim")}>Fim</label>
          <input
            id={id("fim")} type="time" className={`field-input ${horarioTravado ? travado : ""}`} value={fim}
            onChange={(e) => setFim(e.target.value)} readOnly={horarioTravado} placeholder="em andamento"
          />
        </div>
        <div className={fim ? "sm:col-span-6" : "sm:col-span-2"}>
          <label className="field-label" htmlFor={id("tags")}>Tags</label>
          <input id={id("tags")} className="field-input" value={tagsTexto} onChange={(e) => setTagsTexto(e.target.value)} placeholder="Separadas por vírgula" />
        </div>
      </div>
      {erro && <p className="field-error mt-2" role="alert">{erro}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" className="btn-primary !py-1.5 text-xs" disabled={salvando}>{salvando ? "Salvando…" : "Salvar"}</button>
        <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={onCancelar}>Cancelar</button>
      </div>
    </form>
  );
}

/**
 * O campo "Meta" dos dois formulários: o de registrar tempo e o de edição.
 *
 * As opções são as metas do dia do lançamento e a atividade avulsa. No dia
 * encerrado as metas saem da lista, porque o servidor recusaria o vínculo; na
 * edição de um lançamento já vinculado, a meta dele continua à vista e o campo
 * trava, já que tirar as horas dela também exige reabrir o dia.
 */
function CampoMeta({
  id, dia, hoje, valor, metasDia, vinculada, onEscolher,
}: {
  id: string;
  dia: string;
  hoje: string;
  /** A escolha efetiva (ver `escolhaEfetiva`). */
  valor: string;
  metasDia: MetasDoDia;
  /** Meta já gravada no lançamento em edição. */
  vinculada?: string;
  onEscolher: (valor: string) => void;
}) {
  const travado = metasDia.encerrado && Boolean(vinculada);
  // A meta já vinculada continua à vista mesmo cancelada: sumir dali faria a
  // tela chamá-la de excluída.
  const abertas = metasDia.metas.filter((m) => recebeHoras(m) || m.id === vinculada);
  const opcoes = metasDia.encerrado ? abertas.filter((m) => m.id === vinculada) : abertas;
  const conhecida = valor === "" || valor === SEM_META || opcoes.some((m) => m.id === valor);
  const aguardando = metasDia.carregando ? "Carregando as metas…" : null;

  return (
    <>
      <label className="field-label" htmlFor={id}>Meta</label>
      <select id={id} className="field-input" value={valor} onChange={(e) => onEscolher(e.target.value)} disabled={travado}>
        {valor === "" && <option value="" disabled>{aguardando ?? "Escolha a meta"}</option>}
        {opcoes.map((m) => <option key={m.id} value={m.id}>{m.descricao}</option>)}
        {/* Com a lista indisponível, a meta gravada não está nela — e isso não
            quer dizer que foi excluída. */}
        {!conhecida && <option value={valor}>{aguardando ?? (metasDia.erro ? "Meta vinculada (lista indisponível)" : "Meta excluída")}</option>}
        <option value={SEM_META}>Sem meta (atividade avulsa)</option>
      </select>
      {metasDia.encerrado ? (
        <p className="mt-1 hint">
          O expediente de {fmtDiaMes(dia)} está encerrado.{" "}
          {travado ? "Reabra-o para alterar as horas das metas dele." : "Reabra-o para vincular horas às metas dele."}
        </p>
      ) : metasDia.erro ? (
        <p className="mt-1 hint">Não foi possível carregar as metas do dia. O lançamento pode ser feito sem meta.</p>
      ) : (
        ehYmdReal(dia) && !metasDia.carregando && abertas.length === 0 && (
          <p className="mt-1 hint">
            {metasDia.metas.length === 0
              ? `Nenhuma meta registrada para ${dia === hoje ? "hoje" : fmtDiaMes(dia)}.`
              : `As metas de ${dia === hoje ? "hoje" : fmtDiaMes(dia)} foram canceladas.`}
          </p>
        )
      )}
    </>
  );
}
