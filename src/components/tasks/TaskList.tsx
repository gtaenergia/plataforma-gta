"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { MessageSquare, Paperclip, Search, SlidersHorizontal, X } from "lucide-react";
import {
  PRIORIDADES,
  STATUS_TAREFA,
  DEMANDANTES,
  CATEGORIAS_PADRAO_TAREFA,
  demandanteLabel,
  ordemDeConclusao,
  rotuloCurto,
  statusLabel,
  trabalhoEntregue,
  type Demandante,
  type Prioridade,
  type StatusTarefa,
  type Task,
} from "@/lib/tasks/types";
import { bloqueioDaTransicao } from "@/lib/tasks/verificacao";
import { resolvedorDeNomes, type PessoaNome } from "@/lib/users/nomes";
import { Alert, Loading } from "@/components/ui";
import { Paginacao, usePaginacao } from "@/components/Paginacao";
import { MarcaPrioridade, PontoStatus } from "./marcadores";
import { FILTROS_PADRAO, ROTULOS_FILTRO, filtrosAtivos, lerFiltros, paraQuery, type Filtros } from "./filtros";

interface Usuario {
  email: string;
  name: string;
}

const PRIORIDADE_PESO: Record<Prioridade, number> = { alta: 0, media: 1, baixa: 2 };


function hoje(): string {
  // Data LOCAL do navegador (não UTC) — evita marcar como atrasada 1 dia antes no Brasil.
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Um prazo está vencido se a data — ou data+hora, quando há hora — já passou e
 * o responsável ainda não entregou. A entrega para o relógio, mesmo antes da
 * verificação: o vermelho cobra quem executa, e ele já cumpriu a parte dele.
 */
function prazoAtrasado(data: string, hora: string, status: StatusTarefa): boolean {
  if (trabalhoEntregue(status) || !data) return false;
  if (hora) return new Date(`${data}T${hora}`).getTime() < Date.now();
  return data < hoje();
}
/** Prazo operacional efetivo: o campo novo, com fallback ao prazo legado. */
function prazoOp(t: Task): string {
  return t.prazoOperacional || t.prazo || "";
}
/** Os prazos preenchidos da tarefa (comercial + operacional). */
function prazosDe(t: Task): string[] {
  return [t.prazoComercial, prazoOp(t)].filter(Boolean);
}
/** Algum dos prazos está vencido (para ordenar as vencidas primeiro). */
function algumAtrasado(t: Task): boolean {
  return prazoAtrasado(t.prazoComercial, t.horaComercial, t.status) || prazoAtrasado(prazoOp(t), t.horaOperacional, t.status);
}
/** Prazo mais próximo entre os dois (para ordenação). */
function prazoMin(t: Task): string {
  const ps = prazosDe(t);
  return ps.length ? ps.reduce((a, b) => (a < b ? a : b)) : "9999-12-31";
}

function formatPrazo(prazo: string): string {
  if (!prazo) return "—";
  const [y, m, d] = prazo.split("-");
  return `${d}/${m}/${y}`;
}

/** "dd/mm/yyyy" + " HH:mm" quando há hora. */
function formatPrazoHora(data: string, hora: string): string {
  if (!data) return "—";
  return formatPrazo(data) + (hora ? ` ${hora}` : "");
}

function formatDataHora(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("pt-BR") + " " + d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

/** Quem está vendo a lista — decide o que o seletor de status oferece. */
export interface UsuarioDaLista {
  email: string;
  podeVerificar: boolean;
}

export function TaskList({ usuario }: { usuario: UsuarioDaLista }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  /** Quem saiu da equipe: só para o nome nas tarefas que fez ("Nome (Desativado)"). */
  const [desativados, setDesativados] = useState<PessoaNome[]>([]);
  /** tarefaId → quantos anexos tem. */
  const [anexos, setAnexos] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);

  // Filtros: o estado nasce da URL e volta para ela a cada mudança, para que
  // abrir uma tarefa e voltar não perca o que estava filtrado.
  const searchParams = useSearchParams();
  const [filtros, setFiltros] = useState<Filtros>(() => lerFiltros(new URLSearchParams(searchParams.toString())));
  const { status: fStatus, resp: fResp, cliente: fCliente, categoria: fCategoria, demandante: fDemandante, busca } = filtros;
  const query = paraQuery(filtros);

  const definir = useCallback((chave: keyof Filtros, valor: string) => {
    setFiltros((prev) => ({ ...prev, [chave]: valor }));
  }, []);

  // `history.replaceState` e não `router.replace`: depois de montado o
  // componente é a fonte da verdade dos filtros, então uma navegação do App
  // Router custaria uma ida ao servidor a cada tecla digitada na busca — e
  // encheria o histórico, quebrando o botão Voltar.
  useEffect(() => {
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  }, [query]);


  useEffect(() => {
    (async () => {
      try {
        const [rt, ru] = await Promise.all([fetch("/api/tarefas"), fetch("/api/usuarios")]);
        const dt = await rt.json();
        const du = await ru.json();
        setTasks(dt.tasks ?? []);
        setAnexos(dt.anexos ?? {});
        setUsuarios(du.usuarios ?? []);
        setDesativados(du.desativados ?? []);
      } catch {
        setErro("Falha ao carregar as tarefas.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const nomeDe = useMemo(() => {
    const nome = resolvedorDeNomes({ usuarios, desativados });
    return (email: string) => nome(email) ?? email;
  }, [usuarios, desativados]);

  // clientes distintos presentes nas tarefas (para o filtro e o autocomplete)
  const clientes = useMemo(() => {
    const set = new Set<string>();
    tasks.forEach((t) => t.cliente && set.add(t.cliente));
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [tasks]);

  // categorias: semente padrão + qualquer valor já usado em alguma tarefa —
  // basta criar uma tarefa com categoria nova para ela aparecer aqui depois.
  const categorias = useMemo(() => {
    const set = new Set<string>(CATEGORIAS_PADRAO_TAREFA);
    tasks.forEach((t) => t.categoria && set.add(t.categoria));
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [tasks]);

  // responsáveis distintos presentes nas tarefas (nomes importados ou e-mails de usuários)
  const responsaveis = useMemo(() => {
    const set = new Set<string>();
    tasks.forEach((t) => t.responsavel && set.add(t.responsavel));
    return Array.from(set).sort((a, b) => nomeDe(a).localeCompare(nomeDe(b), "pt-BR"));
  }, [tasks, nomeDe]);

  const visiveis = useMemo(() => {
    let list = [...tasks];
    if (fStatus === "ativas") list = list.filter((t) => t.status !== "concluida");
    else if (fStatus !== "todas") list = list.filter((t) => t.status === fStatus);
    if (fResp !== "todos") list = list.filter((t) => t.responsavel === fResp);
    if (fCliente !== "todos") list = list.filter((t) => t.cliente === fCliente);
    if (fCategoria !== "todos") list = list.filter((t) => t.categoria === fCategoria);
    if (fDemandante !== "todos") list = list.filter((t) => t.demandante === fDemandante);
    const q = busca.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (t) =>
          t.titulo.toLowerCase().includes(q) ||
          t.descricao.toLowerCase().includes(q) ||
          (t.cliente ?? "").toLowerCase().includes(q),
      );
    }
    // ordenação: abertas, depois entregues (aguardando verificação), depois
    // verificadas; dentro de cada grupo, atrasadas primeiro; prazo mais próximo; prioridade
    list.sort((a, b) => {
      const ca = ordemDeConclusao(a.status);
      const cb = ordemDeConclusao(b.status);
      if (ca !== cb) return ca - cb;
      const aa = algumAtrasado(a) ? 0 : 1;
      const ab = algumAtrasado(b) ? 0 : 1;
      if (aa !== ab) return aa - ab;
      const pa = prazoMin(a);
      const pb = prazoMin(b);
      if (pa !== pb) return pa < pb ? -1 : 1;
      return PRIORIDADE_PESO[a.prioridade] - PRIORIDADE_PESO[b.prioridade];
    });
    return list;
  }, [tasks, fStatus, fResp, fCliente, fCategoria, fDemandante, busca]);

  // volta para a 1ª página quando os filtros/busca mudam
  // O hook compartilhado já volta para a 1ª página quando o total muda.
  const { paginados, controles } = usePaginacao(visiveis);

  function aplicar(task: Task) {
    setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
  }

  async function atualizar(id: string, patch: Record<string, unknown>) {
    setErro(null);
    try {
      const res = await fetch(`/api/tarefas/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(data.error ?? "Falha ao atualizar.");
        // 409: a tarefa mudou desde que a lista carregou. Ela vem na resposta
        // para a linha mostrar o status de agora, e não o de antes.
        if (res.status === 409 && data.task) aplicar(data.task);
        return;
      }
      aplicar(data.task);
    } catch {
      setErro("Falha de conexão ao atualizar a tarefa.");
    }
  }

  async function excluir(id: string, titulo: string) {
    if (!window.confirm(`Excluir a tarefa "${titulo}"?`)) return;
    setErro(null);
    try {
      const res = await fetch(`/api/tarefas/${id}`, { method: "DELETE" });
      if (res.ok) {
        setTasks((prev) => prev.filter((t) => t.id !== id));
      } else {
        const data = await res.json().catch(() => ({}));
        setErro(data.error ?? "Falha ao excluir a tarefa.");
      }
    } catch {
      setErro("Falha de conexão ao excluir a tarefa.");
    }
  }

  const [painelAberto, setPainelAberto] = useState(false);
  const painelRef = useRef<HTMLDivElement>(null);
  const btnFiltrosRef = useRef<HTMLButtonElement>(null);

  // Fecha o painel ao clicar fora dele.
  useEffect(() => {
    if (!painelAberto) return;
    function fechar(e: MouseEvent) {
      if (
        painelRef.current && !painelRef.current.contains(e.target as Node) &&
        btnFiltrosRef.current && !btnFiltrosRef.current.contains(e.target as Node)
      ) setPainelAberto(false);
    }
    document.addEventListener("mousedown", fechar);
    return () => document.removeEventListener("mousedown", fechar);
  }, [painelAberto]);

  const ativos = filtrosAtivos(filtros);
  const totalAtivos = ativos.length;

  function labelDoChip(chave: string): string {
    const v = filtros[chave as keyof Filtros];
    if (chave === "status") {
      if (v === "ativas") return "Ativas";
      if (v === "todas") return "Todas";
      return STATUS_TAREFA.find((s) => s.value === v)?.label ?? v;
    }
    if (chave === "resp") return nomeDe(v);
    if (chave === "demandante") return demandanteLabel(v as Demandante) || v;
    return v;
  }

  function limparTodos() {
    setFiltros({ ...FILTROS_PADRAO });
    setPainelAberto(false);
  }

  if (loading) return <Loading>Carregando tarefas…</Loading>;

  return (
    <div className="space-y-4">
      {/* Toolbar compacta: botão + busca + filtros */}
      <div className="card p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
          <Link href={query ? `/tarefas/nova?${query}` : "/tarefas/nova"} className="btn-primary w-full justify-center sm:w-auto">
            + Nova tarefa
          </Link>
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <input
              type="search"
              aria-label="Buscar por título, descrição ou cliente"
              className="field-input w-full !pl-9"
              placeholder="Buscar por título, descrição ou cliente…"
              value={busca}
              onChange={(e) => definir("busca", e.target.value)}
            />
          </div>
          <div className="relative">
            <button
              ref={btnFiltrosRef}
              type="button"
              onClick={() => setPainelAberto((v) => !v)}
              className={`field-input inline-flex items-center gap-2 whitespace-nowrap ${painelAberto ? "ring-2 ring-gta-indigo/40" : ""}`}
            >
              <SlidersHorizontal className="h-4 w-4" aria-hidden />
              Filtros
              {totalAtivos > 0 && (
                <span className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-gta-indigo px-1.5 text-[11px] font-medium text-white">
                  {totalAtivos}
                </span>
              )}
            </button>

            {/* Painel dropdown */}
            {painelAberto && (
              <div
                ref={painelRef}
                className="absolute right-0 top-full z-30 mt-2 w-72 rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800"
              >
                <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-700">
                  <span className="text-sm font-medium">Filtros</span>
                  {totalAtivos > 0 && (
                    <button type="button" onClick={limparTodos} className="text-xs text-gta-indigo hover:underline">
                      Limpar tudo
                    </button>
                  )}
                </div>
                <div className="space-y-3 p-4">
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Status</label>
                    <select aria-label="Filtrar por status" className="field-input w-full" value={fStatus} onChange={(e) => definir("status", e.target.value)}>
                      <option value="ativas">Ativas (padrão)</option>
                      <option value="todas">Todas</option>
                      {STATUS_TAREFA.map((s) => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Responsável</label>
                    <select aria-label="Filtrar por responsável" className="field-input w-full" value={fResp} onChange={(e) => definir("resp", e.target.value)}>
                      <option value="todos">Todos</option>
                      {responsaveis.map((r) => (
                        <option key={r} value={r}>{nomeDe(r)}</option>
                      ))}
                    </select>
                  </div>
                  {clientes.length > 0 && (
                    <div>
                      <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Cliente</label>
                      <select aria-label="Filtrar por cliente" className="field-input w-full" value={fCliente} onChange={(e) => definir("cliente", e.target.value)}>
                        <option value="todos">Todos</option>
                        {clientes.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Categoria</label>
                    <select aria-label="Filtrar por categoria" className="field-input w-full" value={fCategoria} onChange={(e) => definir("categoria", e.target.value)}>
                      <option value="todos">Todas</option>
                      {categorias.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-500 dark:text-slate-400">Demandante</label>
                    <select aria-label="Filtrar por demandante" className="field-input w-full" value={fDemandante} onChange={(e) => definir("demandante", e.target.value)}>
                      <option value="todos">Todos</option>
                      {DEMANDANTES.map((d) => (
                        <option key={d.value} value={d.value}>{d.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Chips dos filtros ativos + contagem */}
        {(totalAtivos > 0 || busca.trim()) && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {ativos.map((chave) => (
              <span key={chave} className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-700/60">
                <span className="text-slate-500 dark:text-slate-400">{ROTULOS_FILTRO[chave]}:</span>
                <span className="font-medium">{labelDoChip(chave)}</span>
                <button
                  type="button"
                  onClick={() => definir(chave as keyof Filtros, FILTROS_PADRAO[chave as keyof Filtros])}
                  className="ml-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  aria-label={`Remover filtro ${ROTULOS_FILTRO[chave]}`}
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
            ))}
            {busca.trim() && (
              <span className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-700/60">
                <span className="text-slate-500 dark:text-slate-400">Busca:</span>
                <span className="max-w-[120px] truncate font-medium">&ldquo;{busca.trim()}&rdquo;</span>
                <button
                  type="button"
                  onClick={() => definir("busca", "")}
                  className="ml-0.5 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                  aria-label="Remover busca"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
            )}
            {totalAtivos > 0 && (
              <button type="button" onClick={limparTodos} className="text-xs text-gta-indigo hover:underline">
                Limpar filtros
              </button>
            )}
            <span className="ml-auto hint">
              {visiveis.length} tarefa{visiveis.length === 1 ? "" : "s"}
            </span>
          </div>
        )}
        {totalAtivos === 0 && !busca.trim() && (
          <div className="mt-2 text-right">
            <span className="hint">
              {visiveis.length} tarefa{visiveis.length === 1 ? "" : "s"}
            </span>
          </div>
        )}
      </div>

      {erro && <Alert tone="red">{erro}</Alert>}


      {/* lista */}
      <div className="overflow-x-auto card">
        <table className="data-table">
          <thead>
            <tr>
              <th>Status</th>
              <th>Tarefa</th>
              <th className="hidden md:table-cell">Cliente</th>
              <th className="hidden md:table-cell">Categoria</th>
              <th className="hidden md:table-cell">Demandante</th>
              <th className="hidden md:table-cell">Responsável</th>
              <th className="hidden md:table-cell">Prioridade</th>
              <th className="hidden md:table-cell">Prazo comercial</th>
              <th className="hidden md:table-cell">Prazo operacional</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {visiveis.length === 0 && (
              <tr>
                <td colSpan={10} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                  Nenhuma tarefa encontrada. Crie a primeira com “+ Nova tarefa”.
                </td>
              </tr>
            )}
            {paginados.map((t) => (
              <TaskRow
                key={t.id}
                task={t}
                anexos={anexos[t.id] ?? 0}
                nomeDe={nomeDe}
                href={`/tarefas/${t.id}${query ? `?${query}` : ""}`}
                usuario={usuario}
                onStatus={(s) => {
                  // O seletor grava ao mudar: no celular, um toque errado
                  // encerraria a tarefa sem querer. O <select> é controlado,
                  // então cancelar devolve o valor antigo sozinho.
                  if (s === "concluida" && !window.confirm(`Marcar “${t.titulo}” como Concluída (verificada)? A tarefa sai da lista de ativas.`)) return;
                  atualizar(t.id, { status: s, statusEsperado: t.status });
                }}
                onExcluir={() => excluir(t.id, t.titulo)}
              />
            ))}
          </tbody>
        </table>
      </div>

      {/* Componente compartilhado, o mesmo de Propostas, Clientes e Aprovações.
          A cópia que existia aqui já tinha divergido: botões de 32px contra os
          36px do padrão — e, no celular, abaixo do alvo de toque. */}
      <Paginacao {...controles} />
    </div>
  );
}

function TaskRow({
  task: t,
  anexos,
  href,
  usuario,
  nomeDe,
  onStatus,
  onExcluir,
}: {
  task: Task;
  /** Quantos arquivos a tarefa tem (o clipe ao lado do título). */
  anexos: number;
  usuario: UsuarioDaLista;
  /** Endereço da tarefa JÁ com os filtros da lista, para o Voltar reencontrá-los. */
  href: string;
  nomeDe: (email: string) => string;
  onStatus: (s: StatusTarefa) => void;
  onExcluir: () => void;
}) {
  const router = useRouter();
  const concluida = t.status === "concluida";
  const lateCom = prazoAtrasado(t.prazoComercial, t.horaComercial, t.status);
  const lateOp = prazoAtrasado(prazoOp(t), t.horaOperacional, t.status);

  return (
    /* A linha inteira abre a tarefa; os controles próprios (status e excluir)
       param a propagação para não navegar junto. O título continua sendo um
       link de verdade — é o que dá acesso por teclado e "abrir em nova aba". */
    <tr
      onClick={() => router.push(href)}
      className={`cursor-pointer transition hover:bg-slate-50 dark:hover:bg-slate-700/40 ${concluida ? "opacity-50" : ""}`}
    >
      <td className="px-3 py-2.5 align-top md:px-4 md:py-2 md:align-middle">
        {/* O ponto vai por cima do seletor porque <select> não aceita elemento
            dentro. `pointer-events-none` mantém o clique passando para ele. */}
        <span className="relative inline-flex items-center">
          <span className="pointer-events-none absolute left-2 z-10 flex">
            <PontoStatus valor={t.status} />
          </span>
          <select
            value={t.status}
            onClick={(e) => e.stopPropagation()}
            aria-label={`Status de: ${t.titulo}`}
            title={statusLabel(t.status)}
            onChange={(e) => onStatus(e.target.value as StatusTarefa)}
            className="toque select-pilula rounded-md border border-slate-300 bg-transparent py-1 pl-7 pr-6 text-xs text-slate-700 dark:border-slate-600 dark:text-slate-300"
          >
            {STATUS_TAREFA.map((s) => (
              <option key={s.value} value={s.value} disabled={!!bloqueioDaTransicao(t, s.value, usuario)}>
                {rotuloCurto(s.value)}
              </option>
            ))}
          </select>
        </span>
      </td>
      <td className="px-3 py-2.5 md:px-4 md:py-2">
        <Link
          href={href}
          onClick={(e) => e.stopPropagation()}
          className={`text-left font-medium text-gta-navy hover:text-gta-indigo dark:text-slate-100 ${concluida ? "line-through" : ""}`}
        >
          {t.titulo}
        </Link>
        {t.comentarios.length > 0 && (
          <span className="ml-2 inline-flex items-center gap-1 hint" title={`${t.comentarios.length} ${t.comentarios.length === 1 ? "comentário" : "comentários"}`}>
            <MessageSquare className="h-3.5 w-3.5" aria-hidden />
            {t.comentarios.length}
          </span>
        )}
        {anexos > 0 && (
          <span className="ml-2 inline-flex items-center gap-1 hint" title={`${anexos} ${anexos === 1 ? "anexo" : "anexos"}`}>
            <Paperclip className="h-3.5 w-3.5" aria-hidden />
            {anexos}
            <span className="sr-only">{anexos === 1 ? " anexo" : " anexos"}</span>
          </span>
        )}
        {/* No mobile, prioridade/prazo/responsável ficam ocultos nas colunas — mostra o essencial aqui */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 md:hidden">
          <MarcaPrioridade valor={t.prioridade} className="text-[11px]" />
          {t.prazoComercial && (
            <span className={`text-[11px] ${lateCom ? "font-semibold text-red-600 dark:text-red-400" : "text-slate-500 dark:text-slate-400"}`}>
              Com: {formatPrazoHora(t.prazoComercial, t.horaComercial)}
            </span>
          )}
          {prazoOp(t) && (
            <span className={`text-[11px] ${lateOp ? "font-semibold text-red-600 dark:text-red-400" : "text-slate-500 dark:text-slate-400"}`}>
              Op: {formatPrazoHora(prazoOp(t), t.horaOperacional)}
            </span>
          )}
          {t.cliente && <span className="text-[11px] text-slate-500 dark:text-slate-400">· {t.cliente}</span>}
          {t.categoria && <span className="text-[11px] text-slate-500 dark:text-slate-400">· {t.categoria}</span>}
          {demandanteLabel(t.demandante) && <span className="text-[11px] text-slate-500 dark:text-slate-400">· {demandanteLabel(t.demandante)}</span>}
        </div>
      </td>
      <td className="hidden px-4 py-2 text-slate-600 md:table-cell dark:text-slate-300">{t.cliente || <span className="sem-valor">—</span>}</td>
      <td className="hidden px-4 py-2 text-slate-600 md:table-cell dark:text-slate-300">{t.categoria || <span className="sem-valor">—</span>}</td>
      <td className="hidden px-4 py-2 text-slate-600 md:table-cell dark:text-slate-300">{demandanteLabel(t.demandante) || <span className="sem-valor">—</span>}</td>
      <td className="hidden px-4 py-2 text-slate-600 md:table-cell dark:text-slate-300">{nomeDe(t.responsavel)}</td>
      <td className="hidden px-4 py-2 md:table-cell">
        <MarcaPrioridade valor={t.prioridade} />
      </td>
      <td className={`hidden whitespace-nowrap px-4 py-2 md:table-cell ${lateCom ? "font-semibold text-red-600 dark:text-red-400" : "text-slate-600 dark:text-slate-300"}`}>
        {formatPrazoHora(t.prazoComercial, t.horaComercial)}
      </td>
      <td className={`hidden whitespace-nowrap px-4 py-2 md:table-cell ${lateOp ? "font-semibold text-red-600 dark:text-red-400" : "text-slate-600 dark:text-slate-300"}`}>
        {formatPrazoHora(prazoOp(t), t.horaOperacional)}
      </td>
      <td className="px-1 py-2 text-center align-top md:px-2 md:align-middle">
        <button onClick={(e) => { e.stopPropagation(); onExcluir(); }} className="icon-btn" title="Excluir" aria-label={`Excluir: ${t.titulo}`}>
          <X className="h-4 w-4" aria-hidden />
        </button>
      </td>
    </tr>
  );
}
