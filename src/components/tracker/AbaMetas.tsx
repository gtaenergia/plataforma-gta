"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Ban, CalendarClock, CalendarRange, ChevronLeft, ChevronRight, ClipboardCopy, Pause, Pencil, Play, RotateCcw, X } from "lucide-react";
import { useAvisoNaoSalvo } from "@/components/useAvisoNaoSalvo";
import { podeTrocarDeVista, useEdicaoPendente } from "./pendencias";
import { Alert, Badge, EmptyState, Loading, Marca, SectionCard, Segmented } from "@/components/ui";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import {
  RECUSA_EXCLUIR_META_COM_HORAS,
  RECUSA_EXCLUIR_META_DO_PLANO,
  foraDasMetasDoDia,
  intervalosDoDia,
  levadasDoDia,
  minutosPorMeta,
  ordenarMetas,
  situacaoNoPlano,
  textoIntervalos,
  textoResumo,
  type SituacaoNoPlano,
} from "@/lib/expediente/regras";
import {
  STATUS_REALIZADO,
  ehStatusRealizado,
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
  type PlanoSemana,
  type UpdateMetaInput,
} from "@/lib/expediente/types";
import type { Task } from "@/lib/tasks/types";
import { ofereceConcluirPelaMeta } from "@/lib/tasks/verificacao";
import { formatarDuracao, type TimeEntry } from "@/lib/tracker/types";
import { BotaoExportarPdf } from "./BotaoExportarPdf";
import { AlteracaoMeta, LinhaCancelada, MarcasDoPlano, SEM_CONEXAO_REATIVAR, type AcaoAlteracao } from "./AlteracaoMeta";
import { EdicaoMeta } from "./EdicaoMeta";
import { LancamentosDoDia } from "./LancamentosDoDia";
import { NovaMeta } from "./NovaMeta";
import { PainelEquipe } from "./PainelEquipe";
import { PlanejamentoSemana } from "./PlanejamentoSemana";
import { SemanaMetas } from "./SemanaMetas";
import {
  DIA_SEMANA,
  TOM_STATUS,
  acoesDaMeta,
  dataCompletaParaGravar,
  addDias,
  diaDoPeriodo,
  proximoDiaUtilAberto,
  rotuloDia,
  rotuloDiaCurto,
  segundaDaSemana,
  textoPeriodo,
  useEntradas,
  useExpediente,
  ymdLocal,
} from "./comum";

/**
 * Aba "Metas do dia" do Expediente — a planilha "Controle de demanda" dentro
 * da plataforma.
 *
 * Três visões, conforme o filtro de usuário do topo:
 * - o próprio dia (editável), ou o dia de outra pessoa (leitura);
 * - a semana em grade, no formato da planilha;
 * - com "Toda a equipe", o painel de quem encerrou cada dia.
 *
 * Tudo sai de UMA busca por semana: o dia é um recorte dela. Assim, trocar de
 * dia dentro da semana não pisca a tela, e a grade semanal mostra exatamente o
 * que o dia mostrou.
 */

export type Modo = "dia" | "semana";

export function AbaMetas({
  meEmail, meNome, usuarioSelecionado, tarefas, nomeDe, diaInicial, visaoInicial, onVerPessoa, onTarefaAlterada,
}: {
  meEmail: string;
  meNome: string;
  usuarioSelecionado: string;
  tarefas: Task[];
  /** A tarefa mudou de status por aqui (a meta concluída levou a tarefa junto): a lista da tela acompanha. */
  onTarefaAlterada: (tarefa: Task) => void;
  nomeDe: (email: string) => string;
  diaInicial?: string;
  visaoInicial?: Modo;
  onVerPessoa: (email: string, dia: string) => void;
}) {
  const [dia, setDia] = useState(() => diaInicial ?? ymdLocal(new Date()));
  const [modo, setModo] = useState<Modo>(visaoInicial ?? "dia");

  // Os avisos abrem a tela num dia (encerramento) ou numa semana
  // (planejamento) — e podem chegar com a tela já aberta, trocando só a URL.
  useEffect(() => {
    if (diaInicial) {
      setDia(diaInicial);
      setModo(visaoInicial ?? "dia");
    }
  }, [diaInicial, visaoInicial]);

  const segunda = useMemo(() => segundaDaSemana(new Date(`${dia}T12:00:00`)), [dia]);
  const desde = ymdLocal(segunda);
  const ate = somarDias(desde, 7);

  if (usuarioSelecionado === "todos") {
    return (
      <PainelEquipe
        segunda={segunda}
        onTrocarSemana={(n) => setDia(somarDias(desde, n * 7))}
        onEstaSemana={() => setDia(ymdLocal(new Date()))}
        nomeDe={nomeDe}
        tarefas={tarefas}
        onVerPessoa={(email, d) => {
          setDia(d);
          setModo("dia");
          onVerPessoa(email, d);
        }}
        onVerSemana={(email) => {
          setModo("semana");
          onVerPessoa(email, desde);
        }}
      />
    );
  }

  return (
    <ExpedientePessoa
      key={usuarioSelecionado}
      meEmail={meEmail}
      email={usuarioSelecionado}
      nome={usuarioSelecionado === meEmail ? meNome : nomeDe(usuarioSelecionado)}
      dia={dia}
      // Trocar de dia, semana ou visão desmonta o que está na tela: com texto
      // ainda não gravado, pergunta antes (ver ./pendencias).
      setDia={(d) => {
        if (podeTrocarDeVista()) setDia(d);
      }}
      modo={modo}
      setModo={(m) => {
        if (podeTrocarDeVista()) setModo(m);
      }}
      segunda={segunda}
      desde={desde}
      ate={ate}
      tarefas={tarefas}
      nomeDe={nomeDe}
      onTarefaAlterada={onTarefaAlterada}
    />
  );
}

function ExpedientePessoa({
  meEmail, email, nome, dia, setDia, modo, setModo, segunda, desde, ate, tarefas, nomeDe, onTarefaAlterada,
}: {
  meEmail: string;
  email: string;
  nome: string;
  dia: string;
  setDia: (d: string) => void;
  modo: Modo;
  setModo: (m: Modo) => void;
  segunda: Date;
  desde: string;
  ate: string;
  tarefas: Task[];
  nomeDe: (email: string) => string;
  onTarefaAlterada: (tarefa: Task) => void;
}) {
  const { dados, carregando, erro, recarregar, setDados, atual } = useExpediente(desde, ate, email);
  const { entradas, recarregar: recarregarEntradas } = useEntradas(segunda, addDias(segunda, 7), email);
  const souEu = email === meEmail;
  const hoje = ymdLocal(new Date());
  const [planejando, setPlanejando] = useState(false);
  const plano = dados.semanas.find((s) => s.semana === desde) ?? null;
  /**
   * As metas que COMEÇAM na semana: é delas o planejamento. A busca traz também a
   * meta de vários dias que começou na semana anterior e continua nesta — ela
   * aparece nos dias dela, mas não é do plano desta semana.
   */
  const metasDaSemana = useMemo(() => dados.metas.filter((m) => m.dia >= desde && m.dia < ate), [dados.metas, desde, ate]);
  // O lembrete do planejamento vale para a semana corrente da própria pessoa.
  const semanaCorrente = hoje >= desde && hoje < ate;

  const passo = modo === "dia" ? 1 : 7;

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="icon-btn" onClick={() => setDia(somarDias(dia, -passo))} aria-label={modo === "dia" ? "Dia anterior" : "Semana anterior"}>
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <span className="text-sm font-medium text-gta-navy dark:text-slate-100">
            {modo === "dia" ? rotuloDia(dia) : `${fmtDiaMes(desde)} – ${fmtDiaMes(somarDias(desde, 6))}`}
          </span>
          <button type="button" className="icon-btn" onClick={() => setDia(somarDias(dia, passo))} aria-label={modo === "dia" ? "Próximo dia" : "Próxima semana"}>
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
          {/* Na semana, o atalho só some quando a semana exibida é a atual — o
              aviso de planejamento abre na segunda-feira, não no dia de hoje. */}
          {(modo === "dia" ? dia !== hoje : !semanaCorrente) && (
            <button type="button" className="btn-link text-xs" onClick={() => setDia(hoje)}>
              {modo === "dia" ? "Hoje" : "Esta semana"}
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {/* Só na Semana, e não durante a montagem do planejamento: ali a grade some e pode haver rascunho. */}
          {modo === "semana" && !planejando && (
            <BotaoExportarPdf
              // Outra semana ou pessoa: o estado ("Gerando…", erro) não passa para ela.
              key={`${email}|${desde}`}
              className="order-last sm:order-first"
              segunda={desde}
              usuario={email}
              nomeDe={() => nome}
              tarefas={tarefas}
              desabilitado={!atual}
            />
          )}
          <Segmented
            value={modo}
            onChange={setModo}
            aria="Visão"
            options={[
              { value: "dia", label: "Dia" },
              { value: "semana", label: "Semana" },
            ]}
          />
        </div>
      </div>

      {souEu && semanaCorrente && modo === "dia" && !carregando && !plano && (
        <Alert tone="indigo">
          O planejamento desta semana ainda não foi enviado.{" "}
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setModo("semana");
              setPlanejando(true);
            }}
          >
            Planejar a semana
          </button>
        </Alert>
      )}

      {(carregando && dados.metas.length === 0) || (!atual && !erro) ? (
        <Loading />
      ) : modo === "semana" ? (
        <div className="space-y-6">
          <PlanejamentoSemana
            // Irmãos no mesmo pai: cada um com a sua chave (a semana sozinha repetia).
            key={`plano-${desde}`}
            semana={desde}
            metas={metasDaSemana}
            metasNosDias={dados.metas}
            dias={dados.dias}
            plano={plano}
            alteracoes={dados.alteracoes}
            entradas={entradas}
            tarefas={tarefas}
            meEmail={meEmail}
            editavel={souEu}
            planejando={planejando}
            setPlanejando={setPlanejando}
            recarregar={recarregar}
          />
          {!planejando && (
            <SemanaMetas
              key={`semana-${desde}`}
              desde={desde}
              metas={dados.metas}
              dias={dados.dias}
              plano={plano}
              alteracoes={dados.alteracoes}
              entradas={entradas}
              tarefas={tarefas}
              onAbrirDia={(d) => {
                setDia(d);
                setModo("dia");
              }}
            />
          )}
        </div>
      ) : (
        <DiaMetas
          key={dia}
          dia={dia}
          nome={nome}
          email={email}
          nomeDe={nomeDe}
          editavel={souEu}
          // A meta de vários dias aparece em cada dia do período.
          metas={ordenarMetas(dados.metas.filter((m) => metaNoDia(m, dia)))}
          metasDaSemana={dados.metas}
          registro={dados.dias.find((d) => d.dia === dia) ?? null}
          diasEncerrados={new Set(dados.dias.filter(estaEncerrado).map((d) => d.dia))}
          plano={plano}
          alteracoes={dados.alteracoes}
          entradas={entradas}
          tarefas={tarefas}
          meEmail={meEmail}
          aoMudarMeta={(meta) => setDados((d) => ({ ...d, metas: d.metas.map((m) => (m.id === meta.id ? meta : m)) }))}
          recarregar={recarregar}
          recarregarEntradas={recarregarEntradas}
          onTarefaAlterada={onTarefaAlterada}
        />
      )}
    </div>
  );
}

// ------------------------------------------------------------------ o dia

function DiaMetas({
  dia, nome, email, nomeDe, editavel, metas, metasDaSemana, registro, diasEncerrados, plano, alteracoes, entradas, tarefas, meEmail,
  aoMudarMeta, recarregar, recarregarEntradas, onTarefaAlterada,
}: {
  dia: string;
  nome: string;
  /** De quem é o dia: os lançamentos listados são os dessa pessoa. */
  email: string;
  nomeDe: (email: string) => string;
  editavel: boolean;
  metas: Meta[];
  /** As metas da semana inteira: a cópia de hoje continua a meta planejada de ontem (ver `origensNaSemana`). */
  metasDaSemana: Meta[];
  registro: DiaExpediente | null;
  /** Dias da semana já encerrados — a sugestão de "Nova data" passa por cima deles. */
  diasEncerrados: ReadonlySet<string>;
  /** O planejamento da semana do dia, com a referência. */
  plano: PlanoSemana | null;
  alteracoes: AlteracaoPlano[];
  entradas: TimeEntry[];
  tarefas: Task[];
  meEmail: string;
  aoMudarMeta: (m: Meta) => void;
  recarregar: () => Promise<void>;
  recarregarEntradas: () => Promise<void>;
  onTarefaAlterada: (tarefa: Task) => void;
}) {
  const encerrado = estaEncerrado(registro);
  const podeEditar = editavel && !encerrado;
  const hoje = ymdLocal(new Date());
  const situacoes = useMemo(
    () => new Map(metas.map((m) => [m.id, situacaoNoPlano(m, plano, hoje, alteracoes, metasDaSemana)])),
    [metas, plano, hoje, alteracoes, metasDaSemana],
  );

  const [erro, setErro] = useState<string | null>(null);
  const [processando, setProcessando] = useState(false);
  const [justificativa, setJustificativa] = useState(registro?.justificativaHorario ?? "");
  const [copiado, setCopiado] = useState(false);
  const [aviso, setAviso] = useState<string | null>(null);
  /** Metas com texto digitado e ainda não gravado, e painéis de alteração com rascunho — o aviso de saída depende disso. */
  const [sujas, setSujas] = useState<ReadonlySet<string>>(new Set());
  /** Meta nova digitada e ainda não incluída. */
  const [rascunho, setRascunho] = useState(false);
  const pendenteNoDia = sujas.size > 0 || rascunho || (podeEditar && justificativa !== (registro?.justificativaHorario ?? ""));
  useAvisoNaoSalvo(pendenteNoDia);
  useEdicaoPendente(`dia-${dia}`, pendenteNoDia);
  /**
   * Gravações em curso. O texto de uma meta é gravado ao sair do campo, e
   * clicar em "Encerrar expediente" é justamente o que tira o foco dele: sem
   * esperar essas gravações, o relatório do encerramento saía sem a observação
   * recém-digitada.
   */
  const gravando = useRef(new Set<Promise<boolean>>());

  const [rodando, setRodando] = useState<TimeEntry | null>(null);
  const [agora, setAgora] = useState(() => new Date());
  /** Os lançamentos ficam no fim do dia, depois das metas: os atalhos do horário rolam até eles. */
  function irParaLancamentos() {
    document.getElementById("lancamentos-do-dia")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  // Também nos dias anteriores: o cronômetro esquecido na meta de ontem aparece
  // no dia dela, com o botão Parar.
  useEffect(() => {
    if (!editavel) return;
    fetch("/api/tracker/rodando").then((r) => r.json()).then((d) => setRodando(d.entrada ?? null)).catch(() => {});
  }, [editavel]);
  /** O cronômetro diz respeito a este dia: é hoje, ou ele corre numa meta deste dia. */
  const rodandoAqui = rodando && (dia === hoje || metas.some((m) => m.id === rodando.metaId)) ? rodando : null;
  /**
   * Início ou parada em curso. Com o botão de iniciar visível em todas as metas,
   * dois toques antes da resposta disparavam dois inícios que viam o mesmo
   * cronômetro rodando, e ficavam dois abertos. O ref barra o segundo toque
   * antes mesmo de o estado desabilitar os botões.
   */
  const [cronometrando, setCronometrando] = useState(false);
  const travaCronometro = useRef(false);
  // O total do dia anda junto com o cronômetro em andamento.
  useEffect(() => {
    if (!rodando) return;
    const t = setInterval(() => setAgora(new Date()), 30000);
    return () => clearInterval(t);
  }, [rodando]);

  const { intervalos, minutos } = useMemo(() => intervalosDoDia(entradas, dia, agora), [entradas, dia, agora]);
  const porMeta = useMemo(() => minutosPorMeta(entradas, agora), [entradas, agora]);
  const fora = useMemo(() => foraDasMetasDoDia(entradas, dia, metas, agora), [entradas, dia, metas, agora]);
  // Encerrado, vale a fotografia do encerramento: é o número que foi enviado.
  const minutosDia = encerrado ? registro!.minutosApontados : minutos;
  /** A observação de horário é opcional: o campo abre quando a pessoa pede, ou quando já tem texto. */
  const [abrirJustificativa, setAbrirJustificativa] = useState(false);
  const mostrarJustificativa = abrirJustificativa || Boolean(justificativa || registro?.justificativaHorario);

  /**
   * Sem mudança, o mesmo conjunto: o painel de alteração avisa a cada desenho
   * em que o rascunho muda, e um conjunto novo a cada chamada redesenharia a
   * tela à toa.
   */
  function marcarSuja(id: string, suja: boolean) {
    setSujas((s) => {
      if (s.has(id) === suja) return s;
      const n = new Set(s);
      if (suja) n.add(id);
      else n.delete(id);
      return n;
    });
  }

  async function chamar(url: string, metodo: string, corpo?: unknown) {
    const res = await fetch(url, {
      method: metodo,
      headers: corpo === undefined ? undefined : { "Content-Type": "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  async function adicionar(descricao: string, tarefaId: string, diaFim: string): Promise<boolean> {
    setErro(null);
    const { res, data } = await chamar("/api/expediente/metas", "POST", { dia, descricao, tarefaId, diaFim });
    if (!res.ok) {
      setErro(data.error ?? "Não foi possível incluir a meta.");
      return false;
    }
    await recarregar();
    return true;
  }

  function alterar(meta: Meta, patch: UpdateMetaInput): Promise<boolean> {
    const p = (async () => {
      setErro(null);
      // Otimista: o clique no status precisa responder na hora.
      aoMudarMeta({ ...meta, ...patch } as Meta);
      const { res, data } = await chamar(`/api/expediente/metas/${meta.id}`, "PATCH", patch);
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível gravar a alteração.");
        await recarregar();
        return false;
      }
      aoMudarMeta(data.meta);
      return true;
    })();
    gravando.current.add(p);
    p.finally(() => gravando.current.delete(p));
    return p;
  }

  /**
   * A edição pelo lápis (descrição e tarefa). Devolve a recusa, que o painel
   * mostra junto dos campos. A semana é buscada de novo, como no planejamento:
   * a referência do plano guarda a descrição e a tarefa. Trocada a tarefa, os
   * lançamentos da meta foram junto, e as horas também são buscadas de novo.
   */
  async function editar(meta: Meta, patch: UpdateMetaInput): Promise<string | null> {
    setErro(null);
    try {
      const { res, data } = await chamar(`/api/expediente/metas/${meta.id}`, "PATCH", patch);
      if (!res.ok) return data.error ?? "Não foi possível gravar a alteração.";
    } catch {
      return "Sem conexão com o servidor. A alteração não foi gravada.";
    }
    await Promise.all([recarregar(), patch.tarefaId !== undefined ? recarregarEntradas() : null]);
    return null;
  }

  /**
   * Marca a tarefa da meta como "Concluída" (entregue: ela segue para a
   * verificação). Vai o status que a tela mostrava — se a tarefa mudou nesse
   * meio-tempo, a rota recusa e devolve a atual, e a pergunta deixa de valer.
   */
  async function concluirTarefa(tarefa: Task): Promise<string | null> {
    try {
      const { res, data } = await chamar(`/api/tarefas/${tarefa.id}`, "PATCH", { status: "entregue", statusEsperado: tarefa.status });
      if (data.task) onTarefaAlterada(data.task);
      if (!res.ok) return data.error ?? "Não foi possível marcar a tarefa como Concluída.";
    } catch {
      return "Sem conexão com o servidor. A tarefa não foi alterada.";
    }
    return null;
  }

  /**
   * Devolve a recusa da meta protegida, para o cartão abrir o painel de
   * cancelamento com ela: a tela pode não saber que a meta ficou protegida — a
   * referência fixou à meia-noite, ou o cronômetro foi ligado em outra aba.
   */
  async function excluir(meta: Meta): Promise<string | null> {
    if (!confirm(`Excluir a meta “${meta.descricao}”?`)) return null;
    setErro(null);
    const { res, data } = await chamar(`/api/expediente/metas/${meta.id}`, "DELETE");
    await recarregar();
    if (data.error === RECUSA_EXCLUIR_META_DO_PLANO || data.error === RECUSA_EXCLUIR_META_COM_HORAS) return data.error;
    if (!res.ok) setErro(data.error ?? "Não foi possível excluir a meta.");
    return null;
  }

  /** A cancelada volta a pendente; o motivo e o detalhe ficam no registro. */
  async function reativar(meta: Meta): Promise<string | null> {
    setErro(null);
    const { res, data } = await chamar(`/api/expediente/metas/${meta.id}/alteracao`, "POST", { acao: "reativar" });
    if (!res.ok) return data.error ?? "Não foi possível reativar a meta.";
    await recarregar();
    return null;
  }

  /**
   * Nada impede o encerramento: a meta sem resultado fica pendente no relatório.
   * O cronômetro que ainda corria no dia é parado pela rota.
   */
  async function encerrar() {
    // A meta digitada e não incluída ficaria de fora do encerramento, calada.
    if (rascunho && !confirm("Há uma meta digitada e não incluída. Encerrar o expediente sem ela?")) return;
    setErro(null);
    setAviso(null);
    setProcessando(true);
    try {
      // A gravação recusada já mostrou o erro dela; o encerramento segue mesmo assim.
      await Promise.all(gravando.current);
      const { res, data } = await chamar(`/api/expediente/dias/${dia}/encerrar`, "POST", { justificativaHorario: justificativa });
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível encerrar o expediente.");
        return;
      }
      const partes: string[] = [];
      if (data.cronometroParado) {
        partes.push("O cronômetro em andamento foi parado.");
        setRodando(null);
        await recarregarEntradas();
      }
      if (data.avisados) {
        partes.push(data.avisados === 1 ? "1 pessoa da equipe foi avisada." : `${data.avisados} pessoas da equipe foram avisadas.`);
      }
      setAviso(partes.join(" ") || null);
      await recarregar();
    } finally {
      setProcessando(false);
    }
  }

  async function reabrir() {
    if (!confirm("Reabrir o expediente deste dia para correção? Ao encerrar de novo, quem acompanha a equipe recebe o relatório atualizado.")) return;
    setErro(null);
    setAviso(null);
    const { res, data } = await chamar(`/api/expediente/dias/${dia}/reabrir`, "POST");
    if (!res.ok) setErro(data.error ?? "Não foi possível reabrir o expediente.");
    await recarregar();
  }

  async function copiarResumo() {
    const texto = textoResumo({
      nome,
      dia,
      diaSemana: DIA_SEMANA[new Date(`${dia}T12:00:00`).getDay()].toLowerCase(),
      metas,
      horario: textoIntervalos(intervalos),
      minutosApontadosDia: minutosDia,
      justificativaHorario: justificativa,
      minutosPorMeta: porMeta,
      naoPlanejadas: new Set(metas.filter((m) => situacoes.get(m.id)?.naoPlanejada).map((m) => m.id)),
      levadas: levadasDoDia(dia, alteracoes, new Set(metas.map((m) => m.id))),
    });
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(true);
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      setErro("O navegador não permitiu copiar. Selecione o texto do relatório manualmente.");
    }
  }

  /**
   * Só a meta e a descrição: tarefa, cliente e categoria o servidor tira da
   * própria meta. Com outro cronômetro rodando, a rota o encerra no mesmo
   * instante — trocar de atividade é um toque, sem parar antes.
   */
  async function comTravaDoCronometro(acao: () => Promise<void>) {
    if (travaCronometro.current) return;
    travaCronometro.current = true;
    setCronometrando(true);
    try {
      await acao();
    } finally {
      travaCronometro.current = false;
      setCronometrando(false);
    }
  }

  function iniciarCronometro(meta: Meta) {
    return comTravaDoCronometro(async () => {
      setErro(null);
      const { res, data } = await chamar("/api/tracker", "POST", { metaId: meta.id, descricao: meta.descricao });
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível iniciar o cronômetro.");
        return;
      }
      setRodando(data.entrada);
      await recarregarEntradas();
    });
  }

  function pararCronometro() {
    return comTravaDoCronometro(async () => {
      if (!rodando) return;
      const { res, data } = await chamar(`/api/tracker/${rodando.id}/parar`, "POST");
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível parar o cronômetro.");
        return;
      }
      setRodando(null);
      setAgora(new Date());
      await recarregarEntradas();
    });
  }

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}

      {encerrado ? (
        <Alert tone="green" titulo="Expediente encerrado">
          em {new Date(registro!.encerradoEm).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
          {registro!.encerramentos > 1 ? " (relatório atualizado)" : ""}.
          {aviso && ` ${aviso}`}
        </Alert>
      ) : (
        !editavel && dia < hoje && metas.length > 0 && <Alert tone="amber">Este expediente ainda não foi encerrado.</Alert>
      )}

      {/* Horário — a antiga coluna da planilha, agora vinda dos lançamentos */}
      <SectionCard
        title="Horário"
        actions={dia <= hoje && <button type="button" className="btn-link text-sm" onClick={irParaLancamentos}>Lançamentos</button>}
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <p className="text-sm text-gta-navy dark:text-slate-100">
            {intervalos.length > 0 ? textoIntervalos(intervalos) : <span className="sem-valor">Nenhum lançamento de horas neste dia.</span>}
          </p>
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">{formatarDuracao(minutosDia)}</p>
        </div>
        {fora && (
          <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm text-slate-700 dark:text-slate-300">
            <span>Fora das metas: {formatarDuracao(fora.minutos)}</span>
            {podeEditar && fora.semMeta && (
              <button type="button" className="btn-link toque text-xs" onClick={irParaLancamentos}>
                Vincular nos lançamentos do dia
              </button>
            )}
          </p>
        )}
        {rodandoAqui && (
          <div className="subcard-destaque mt-3 flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 truncate text-sm text-gta-navy dark:text-slate-100">
              Cronômetro em andamento: {rodandoAqui.descricao || "(sem descrição)"}
            </span>
            <button type="button" className="btn-danger !py-1.5 text-xs" onClick={pararCronometro} disabled={cronometrando}>
              <Pause className="h-4 w-4" aria-hidden /> Parar
            </button>
          </div>
        )}
        {podeEditar && dia <= hoje && intervalos.length === 0 && !rodandoAqui && (
          <p className="mt-2 hint">
            O horário é preenchido pelos lançamentos do dia. Use o botão de iniciar ao lado de cada meta, ou registre o tempo em Registrar tempo, mais abaixo.
          </p>
        )}
        {!mostrarJustificativa && podeEditar && dia <= hoje && (
          <button type="button" className="btn-link mt-3 text-xs" onClick={() => setAbrirJustificativa(true)}>
            Incluir observação de horário
          </button>
        )}
        {mostrarJustificativa && (podeEditar || registro?.justificativaHorario) && (
          <div className="mt-4">
            <label className="field-label" htmlFor="exp-justificativa">Observações de horário{podeEditar ? " (opcional)" : ""}</label>
            {podeEditar ? (
              <textarea
                id="exp-justificativa"
                className="field-input min-h-[60px]"
                value={justificativa}
                onChange={(e) => setJustificativa(e.target.value)}
              />
            ) : (
              <p className="text-sm text-slate-700 dark:text-slate-300">{registro?.justificativaHorario || <span className="sem-valor">—</span>}</p>
            )}
          </div>
        )}
      </SectionCard>

      {/* Metas */}
      <SectionCard
        title="Metas"
        subtitle={
          podeEditar
            ? "Uma linha por meta. Ao fim do dia, indique o que foi realizado. A meta de vários dias recebe o resultado no último dia dela."
            : undefined
        }
      >
        {metas.length === 0 ? (
          <EmptyState>{editavel ? "Nenhuma meta registrada para este dia." : "Nenhuma meta registrada."}</EmptyState>
        ) : (
          <ul className="space-y-3">
            {metas.map((m) => {
              const situacao = situacoes.get(m.id) ?? situacaoNoPlano(m, plano, hoje, alteracoes, metasDaSemana);
              const tarefa = tarefas.find((t) => t.id === m.tarefaId);
              const minutosDaMeta = porMeta.get(m.id) ?? 0;
              // `porMeta` tem a chave mesmo para lançamento de 0 min.
              const temLancamento = porMeta.has(m.id);
              return (
                <li key={m.id}>
                  {m.status === "cancelada" ? (
                    <MetaCancelada
                      meta={m}
                      situacao={situacao}
                      tarefa={tarefa}
                      minutos={minutosDaMeta}
                      onReativar={podeEditar ? () => reativar(m) : undefined}
                    />
                  ) : podeEditar ? (
                    <MetaEditavel
                      meta={m}
                      dia={dia}
                      hoje={hoje}
                      tarefa={tarefa}
                      tarefas={tarefas}
                      meEmail={meEmail}
                      situacao={situacao}
                      sugestao={proximoDiaUtilAberto(hoje > dia ? hoje : dia, diasEncerrados)}
                      minutos={minutosDaMeta}
                      temLancamento={temLancamento}
                      podeCronometrar={dia === hoje}
                      emAndamento={rodando?.metaId === m.id}
                      cronometrando={cronometrando}
                      onAlterar={(patch) => alterar(m, patch)}
                      onEditar={(patch) => editar(m, patch)}
                      onConcluirTarefa={concluirTarefa}
                      onExcluir={() => excluir(m)}
                      onAlterado={recarregar}
                      onCronometrar={() => iniciarCronometro(m)}
                      onParar={pararCronometro}
                      onSuja={(s) => marcarSuja(m.id, s)}
                      onRascunhoAlteracao={(s) => marcarSuja(`alteracao-${m.id}`, s)}
                      onRascunhoEdicao={(s) => marcarSuja(`edicao-${m.id}`, s)}
                    />
                  ) : (
                    <MetaLeitura meta={m} dia={dia} situacao={situacao} tarefa={tarefa} minutos={minutosDaMeta} />
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {podeEditar && <NovaMeta idBase="nova-meta" dia={dia} tarefas={tarefas} meEmail={meEmail} onAdicionar={adicionar} onRascunho={setRascunho} />}
      </SectionCard>

      {/* Os lançamentos de horas do dia: era a aba Lançamentos. */}
      <LancamentosDoDia
        dia={dia}
        meEmail={meEmail}
        usuario={email}
        tarefas={tarefas}
        nomeDe={nomeDe}
        entradas={entradas}
        recarregarEntradas={recarregarEntradas}
        rodando={rodando}
        setRodando={setRodando}
        metas={metas}
        encerrado={encerrado}
      />

      {editavel && (
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end">
          <button type="button" className="btn-secondary" onClick={copiarResumo} disabled={metas.length === 0}>
            <ClipboardCopy className="h-4 w-4" aria-hidden /> {copiado ? "Resumo copiado" : "Copiar resumo"}
          </button>
          {encerrado ? (
            <button type="button" className="btn-secondary" onClick={reabrir}>Reabrir expediente</button>
          ) : (
            // Um dia futuro só se planeja; encerrar é para o que já aconteceu.
            dia <= hoje && (
              <button type="button" className="btn-primary" onClick={encerrar} disabled={processando}>
                {processando ? "Encerrando…" : "Encerrar expediente"}
              </button>
            )
          )}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ uma meta

function Origem({ meta }: { meta: Meta }) {
  if (!meta.reprogramadaDe) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span className="hint">Reprogramada de {fmtDiaMes(meta.reprogramadaDe)}</span>
      {/* Adiada mais de uma vez é o sinal de gargalo — por isso a pílula, e só aí. */}
      {meta.reprogramacoes > 1 && <Badge tone="amber">Adiada {meta.reprogramacoes} vezes</Badge>}
    </span>
  );
}

/**
 * O período da meta de vários dias: "Seg 01/12 a Qua 03/12 · dia 2 de 3". A de
 * um dia só não mostra nada.
 */
function Periodo({ meta, dia }: { meta: Meta; dia: string }) {
  if (!ehVariosDias(meta)) return null;
  return <span className="hint">Vários dias: {textoPeriodo(meta)} · {diaDoPeriodo(meta, dia)}</span>;
}

/**
 * "Tempo apontado: 1h 35min" — só quando a meta já recebeu horas. Em forma de
 * rótulo porque o particípio depois da duração não concorda sempre: "45min
 * apontadas" é erro, e "1h 35min apontados" também.
 */
function HorasDaMeta({ minutos, temLancamento = false }: { minutos: number; temLancamento?: boolean }) {
  if (minutos <= 0) return temLancamento ? <span className="hint">Tempo apontado: menos de 1 min</span> : null;
  return <span className="hint">Tempo apontado: {formatarDuracao(minutos)}</span>;
}

/**
 * A meta cancelada: riscada, com o motivo e a hora do registro. Sem cronômetro,
 * sem "Realizado" e sem edição — o desfecho dela já foi dado, com motivo. Volta
 * a valer por "Reativar", enquanto o dia estiver aberto (`onReativar`).
 */
function MetaCancelada({
  meta, situacao, tarefa, minutos, onReativar,
}: {
  meta: Meta;
  situacao: SituacaoNoPlano;
  tarefa?: Task;
  minutos: number;
  /** Ausente = só leitura. Devolve a recusa do servidor. */
  onReativar?: () => Promise<string | null>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [reativando, setReativando] = useState(false);
  async function reativar() {
    if (!onReativar) return;
    setReativando(true);
    try {
      setErro(await onReativar());
    } catch {
      setErro(SEM_CONEXAO_REATIVAR);
    } finally {
      setReativando(false);
    }
  }
  return (
    <div className="subcard">
      <p className="font-medium text-slate-500 line-through dark:text-slate-400">{meta.descricao}</p>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
        {tarefa && <span className="hint">Tarefa: {tarefa.titulo}</span>}
        <HorasDaMeta minutos={minutos} />
        <Origem meta={meta} />
        <MarcasDoPlano meta={meta} situacao={situacao} />
      </div>
      <LinhaCancelada meta={meta} situacao={situacao} />
      {onReativar && (
        <button type="button" className="btn-link toque mt-2 text-sm" onClick={reativar} disabled={reativando}>
          <RotateCcw className="h-4 w-4" aria-hidden /> {reativando ? "Reativando…" : "Reativar"}
        </button>
      )}
      {erro && <p className="field-error mt-2" role="alert">{erro}</p>}
    </div>
  );
}

function MetaLeitura({ meta, dia, situacao, tarefa, minutos }: { meta: Meta; dia: string; situacao: SituacaoNoPlano; tarefa?: Task; minutos: number }) {
  // Registros antigos: o motivo escolhido nos botões, antes de 12/2026.
  const motivo = exigePlano(meta.status) ? motivoAlteracaoLabel(meta.motivo) : "";
  const emCurso = emAndamentoNoDia(meta, dia);
  return (
    <div className="subcard">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium text-gta-navy dark:text-slate-100">{meta.descricao}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <Periodo meta={meta} dia={dia} />
            {tarefa && <span className="hint">Tarefa: {tarefa.titulo}</span>}
            <HorasDaMeta minutos={minutos} />
            <Origem meta={meta} />
            <MarcasDoPlano meta={meta} situacao={situacao} />
          </div>
        </div>
        {emCurso ? (
          <Marca tone="slate">Até {rotuloDiaCurto(fimDaMeta(meta))}</Marca>
        ) : (
          <Marca tone={TOM_STATUS[meta.status]}>{statusMetaLabel(meta.status)}</Marca>
        )}
      </div>
      {(motivo || meta.observacao || (exigePlano(meta.status) && meta.planoAcao)) && (
        <dl className="mt-2 space-y-1 text-sm">
          {motivo && (
            <div>
              <dt className="inline font-medium text-slate-700 dark:text-slate-300">Motivo: </dt>
              <dd className="inline text-slate-700 dark:text-slate-300">{motivo}</dd>
            </div>
          )}
          {meta.observacao && (
            <div>
              <dt className="inline font-medium text-slate-700 dark:text-slate-300">Observação: </dt>
              <dd className="inline text-slate-700 dark:text-slate-300">{meta.observacao}</dd>
            </div>
          )}
          {exigePlano(meta.status) && meta.planoAcao && (
            <div>
              <dt className="inline font-medium text-slate-700 dark:text-slate-300">Plano de ação: </dt>
              <dd className="inline text-slate-700 dark:text-slate-300">{meta.planoAcao}</dd>
            </div>
          )}
        </dl>
      )}
    </div>
  );
}

function MetaEditavel({
  meta, dia, hoje, tarefa, tarefas, meEmail, situacao, sugestao, minutos, temLancamento, podeCronometrar, emAndamento, cronometrando,
  onAlterar, onEditar, onConcluirTarefa, onExcluir, onAlterado, onCronometrar, onParar, onSuja, onRascunhoAlteracao, onRascunhoEdicao,
}: {
  meta: Meta;
  dia: string;
  hoje: string;
  tarefa?: Task;
  /** Para o seletor de tarefa da edição. */
  tarefas: Task[];
  meEmail: string;
  situacao: SituacaoNoPlano;
  /** A "Nova data" sugerida ao mudar de dia. */
  sugestao: string;
  /** Minutos já apontados nesta meta. */
  minutos: number;
  /** Há lançamento ligado à meta, ainda que de 0 min (ver `acoesDaMeta`). */
  temLancamento: boolean;
  podeCronometrar: boolean;
  /** O cronômetro em andamento é desta meta. */
  emAndamento: boolean;
  /** Um início ou uma parada do cronômetro ainda espera a resposta. */
  cronometrando: boolean;
  onAlterar: (patch: UpdateMetaInput) => Promise<boolean>;
  /** A edição pelo lápis: devolve a recusa do servidor, ou null quando gravou. */
  onEditar: (patch: UpdateMetaInput) => Promise<string | null>;
  /** Marca a tarefa como "Concluída": devolve a recusa, ou null quando gravou. */
  onConcluirTarefa: (tarefa: Task) => Promise<string | null>;
  /** Devolve a recusa da meta protegida, quando o servidor a protegeu. */
  onExcluir: () => Promise<string | null>;
  /** A mudança de dia ou o cancelamento foi gravado. */
  onAlterado: () => Promise<void>;
  onCronometrar: () => void;
  onParar: () => void;
  onSuja: (suja: boolean) => void;
  onRascunhoAlteracao: (temRascunho: boolean) => void;
  onRascunhoEdicao: (temRascunho: boolean) => void;
}) {
  const [editando, setEditando] = useState(false);
  const [observacao, setObservacao] = useState(meta.observacao);
  const [planoAcao, setPlanoAcao] = useState(meta.planoAcao);
  const id = (campo: string) => `meta-${meta.id}-${campo}`;
  const plano = exigePlano(meta.status);
  /** Meta de vários dias num dia que não é o último: o resultado fica para o fim. */
  const emCurso = emAndamentoNoDia(meta, dia);
  const [editandoPeriodo, setEditandoPeriodo] = useState(false);
  const acoes = acoesDaMeta(meta, situacao.noPlano, minutos, emAndamento, hoje, temLancamento);
  /**
   * O painel de alteração abre no próprio cartão, junto do botão tocado — no
   * alerta do topo, no celular, a recusa ficaria fora da tela. `aviso` é a recusa
   * da exclusão que levou a ele.
   */
  const [painel, setPainel] = useState<{ acao: AcaoAlteracao; aviso?: string } | null>(null);
  const [recusa, setRecusa] = useState<string | null>(null);

  async function remover() {
    setRecusa(null);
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

  /** Grava o texto ao sair do campo — só se mudou. */
  async function gravarTexto(campo: "observacao" | "planoAcao", valor: string) {
    const limpo = valor.trim();
    if (limpo === meta[campo]) {
      onSuja(false);
      return;
    }
    if (await onAlterar({ [campo]: limpo })) onSuja(false);
  }

  /**
   * A meta acabou de ficar "Completo" e a tarefa dela ainda está em aberto: a
   * pergunta aparece uma vez, no momento da marcação. Derivada do status, ela
   * voltaria toda vez que o dia fosse aberto — e a meta concluída raramente é a
   * tarefa inteira.
   */
  const [conclusao, setConclusao] = useState<"pergunta" | "gravando" | "feita" | null>(null);
  const [recusaTarefa, setRecusaTarefa] = useState<string | null>(null);

  async function marcarRealizado(status: NonNullable<UpdateMetaInput["status"]>) {
    const virouCompleto = status === "completo" && meta.status !== "completo";
    setRecusaTarefa(null);
    setConclusao(null);
    if ((await onAlterar({ status })) && virouCompleto && ofereceConcluirPelaMeta(tarefa)) setConclusao("pergunta");
  }

  async function concluirTarefa() {
    if (!tarefa) return;
    setRecusaTarefa(null);
    setConclusao("gravando");
    const recusada = await onConcluirTarefa(tarefa);
    setRecusaTarefa(recusada);
    setConclusao(recusada ? null : "feita");
  }

  return (
    <div className="subcard">
      {/* No celular, os ícones descem para a linha de baixo quando não cabem ao
          lado da descrição: com quatro botões de 44px na mesma linha, ela
          quebrava palavra a palavra. */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-56">
          <p className="font-medium text-gta-navy dark:text-slate-100">{meta.descricao}</p>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {emAndamento && <Marca tone="indigo">Em andamento</Marca>}
            <Periodo meta={meta} dia={dia} />
            {tarefa && <span className="hint">Tarefa: {tarefa.titulo}</span>}
            <HorasDaMeta minutos={minutos} temLancamento={temLancamento} />
            <Origem meta={meta} />
            <MarcasDoPlano meta={meta} situacao={situacao} />
          </div>
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {emAndamento ? (
            // No celular só o ícone: com o rótulo, os botões tomavam metade da
            // largura do cartão.
            <button
              type="button"
              className="btn-danger !px-2.5 !py-1 text-xs"
              onClick={onParar}
              disabled={cronometrando}
              aria-label="Parar o cronômetro desta meta"
              title="Parar o cronômetro desta meta"
            >
              <Pause className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Parar</span>
            </button>
          ) : podeCronometrar && (
            <button
              type="button"
              className="icon-btn hover:!bg-indigo-50 hover:!text-gta-indigo dark:text-indigo-300 dark:hover:!bg-indigo-900/20"
              onClick={onCronometrar}
              disabled={cronometrando}
              aria-label="Iniciar o cronômetro nesta meta"
              title="Iniciar o cronômetro nesta meta"
            >
              <Play className="h-4 w-4" aria-hidden />
            </button>
          )}
          {acoes.podeMudarDia && (
            <button
              type="button"
              className="icon-btn icon-btn-neutro"
              onClick={() => { setRecusa(null); setEditando(false); setEditandoPeriodo(false); setPainel(painel?.acao === "mudar_dia" ? null : { acao: "mudar_dia" }); }}
              aria-label="Mudar a meta de dia"
              aria-expanded={painel?.acao === "mudar_dia"}
              title="Mudar de dia"
            >
              <CalendarClock className="h-4 w-4" aria-hidden />
            </button>
          )}
          {meta.status !== "cancelada" && (
            <button
              type="button"
              className="icon-btn icon-btn-neutro"
              onClick={() => { setEditando(false); setPainel(null); setEditandoPeriodo(!editandoPeriodo); }}
              aria-label="Alterar o período da meta"
              aria-expanded={editandoPeriodo}
              title="Alterar o período"
            >
              <CalendarRange className="h-4 w-4" aria-hidden />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            onClick={() => { setRecusa(null); setPainel(null); setEditandoPeriodo(false); setEditando(!editando); }}
            aria-label={`Editar a meta “${meta.descricao}”`}
            aria-expanded={editando}
            title="Editar a meta"
          >
            <Pencil className="h-4 w-4" aria-hidden />
          </button>
          {/* Na meta protegida, o X dá lugar ao "Cancelar meta": outro ícone,
              porque ela não some — fica riscada, com o motivo. */}
          {acoes.remover === "cancelar" ? (
            <button
              type="button"
              className="icon-btn"
              onClick={remover}
              aria-label="Cancelar a meta"
              aria-expanded={painel?.acao === "cancelar"}
              title="Cancelar meta"
            >
              <Ban className="h-4 w-4" aria-hidden />
            </button>
          ) : acoes.remover === "excluir" && (
            <button type="button" className="icon-btn" onClick={remover} aria-label="Excluir a meta" title="Excluir a meta">
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>

      {editando && (
        <EdicaoMeta
          meta={meta}
          tarefas={tarefas}
          meEmail={meEmail}
          temLancamento={temLancamento}
          comPeriodo={false}
          onGravar={onEditar}
          onFechar={() => setEditando(false)}
          onRascunho={onRascunhoEdicao}
        />
      )}

      {editandoPeriodo && (
        <PeriodoDaMeta
          meta={meta}
          hoje={hoje}
          onGravar={async (diaFim) => {
            if (await onAlterar({ diaFim })) setEditandoPeriodo(false);
          }}
          onFechar={() => setEditandoPeriodo(false)}
        />
      )}

      {painel && (
        <AlteracaoMeta
          // Trocar entre o calendário e o cancelar recomeça o painel na ação tocada.
          key={`${painel.acao}-${painel.aviso ?? ""}`}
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
          onRascunho={onRascunhoAlteracao}
        />
      )}

      {emCurso ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Resultado no último dia da meta ({rotuloDiaCurto(fimDaMeta(meta))}).
          </p>
          {/* Terminou antes: o período encolhe até este dia, e o resultado aparece aqui. */}
          <button type="button" className="btn-link toque text-sm" onClick={() => void onAlterar({ diaFim: dia === meta.dia ? "" : dia })}>
            Concluir neste dia
          </button>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-sm text-slate-700 dark:text-slate-300">Realizado:</span>
          {/* "Pendente" fica fora do alternador: é o estado de quem ainda não
              classificou, e nenhum botão aceso já diz isso. "Cancelada" também:
              só se cancela pela alteração. */}
          <Segmented
            value={meta.status}
            onChange={(status) => {
              if (ehStatusRealizado(status)) void marcarRealizado(status);
            }}
            aria="Realizado"
            options={STATUS_REALIZADO.map((value) => ({ value, label: statusMetaLabel(value) }))}
          />
        </div>
      )}

      {tarefa && (conclusao === "pergunta" || conclusao === "gravando") && (
        <div className="subcard-destaque mt-3 space-y-3" role="group" aria-label="Concluir a tarefa vinculada">
          <div>
            <p className="text-sm font-medium text-gta-navy dark:text-slate-100">
              Marcar também a tarefa “{tarefa.titulo}” como Concluída?
            </p>
            <p className="mt-1 hint">A tarefa passa a aguardar verificação. Se ainda houver trabalho nela, deixe como está.</p>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button type="button" className="btn-secondary" onClick={() => setConclusao(null)} disabled={conclusao === "gravando"}>
              Agora não
            </button>
            <button type="button" className="btn-primary" onClick={concluirTarefa} disabled={conclusao === "gravando"}>
              {conclusao === "gravando" ? "Gravando…" : "Marcar tarefa como Concluída"}
            </button>
          </div>
        </div>
      )}
      {tarefa && conclusao === "feita" && (
        <p className="mt-3 text-sm text-slate-700 dark:text-slate-300" role="status">
          Tarefa “{tarefa.titulo}” marcada como Concluída. Ela aguarda verificação.
        </p>
      )}
      {recusaTarefa && <p className="field-error mt-3" role="alert">{recusaTarefa}</p>}

      {!emCurso && meta.status !== "pendente" && (
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className={plano ? "" : "sm:col-span-2"}>
            <label className="field-label" htmlFor={id("obs")}>Observação (opcional)</label>
            <textarea
              id={id("obs")}
              className="field-input min-h-[60px]"
              value={observacao}
              onChange={(e) => { setObservacao(e.target.value); onSuja(true); }}
              onBlur={() => gravarTexto("observacao", observacao)}
            />
          </div>
          {plano && (
            <div>
              <label className="field-label" htmlFor={id("plano")}>Plano de ação (opcional)</label>
              <textarea
                id={id("plano")}
                className="field-input min-h-[60px]"
                value={planoAcao}
                onChange={(e) => { setPlanoAcao(e.target.value); onSuja(true); }}
                onBlur={() => gravarTexto("planoAcao", planoAcao)}
              />
            </div>
          )}
        </div>
      )}

      {recusa && <p className="field-error mt-3" role="alert">{recusa}</p>}
    </div>
  );
}

/**
 * O último dia da meta. Vazio, ou o próprio dia de início, = meta de um dia só.
 * A rota recusa o último dia já encerrado e o período que deixaria de fora dia
 * com horas na meta; a recusa aparece no alerta do dia.
 */
function PeriodoDaMeta({
  meta, hoje, onGravar, onFechar,
}: {
  meta: Meta;
  hoje: string;
  onGravar: (diaFim: string) => Promise<void>;
  onFechar: () => void;
}) {
  const [ate, setAte] = useState(fimDaMeta(meta));
  const [gravando, setGravando] = useState(false);
  const idCampo = `meta-${meta.id}-ate`;
  const valido = dataCompletaParaGravar(ate, meta.dia);
  async function gravar() {
    if (!valido) return;
    setGravando(true);
    try {
      await onGravar(ate === meta.dia ? "" : ate);
    } finally {
      setGravando(false);
    }
  }
  return (
    <div className="subcard-destaque mt-3 space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <span className="field-label">Início</span>
          <p className="py-2 text-sm text-gta-navy dark:text-slate-100">{rotuloDiaCurto(meta.dia)}</p>
        </div>
        <div>
          <label className="field-label" htmlFor={idCampo}>Último dia</label>
          <input id={idCampo} type="date" className="field-input" min={meta.dia} value={ate} onChange={(e) => setAte(e.target.value)} />
        </div>
      </div>
      <p className="hint">
        A meta aparece em todos os dias do período e recebe horas em qualquer um deles. O resultado é indicado no último dia.
        {ate > meta.dia && ate < hoje ? " O último dia escolhido já passou." : ""}
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className="btn-secondary" onClick={onFechar} disabled={gravando}>Fechar</button>
        <button type="button" className="btn-primary" onClick={gravar} disabled={gravando || !valido || ate === fimDaMeta(meta)}>
          {gravando ? "Gravando…" : "Gravar período"}
        </button>
      </div>
    </div>
  );
}
