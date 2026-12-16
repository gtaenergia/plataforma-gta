"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { useAvisoNaoSalvo } from "@/components/useAvisoNaoSalvo";
import { Combobox } from "@/components/Combobox";
import { useRouter, useSearchParams } from "next/navigation";
import { urlDaLista } from "./filtros";
import { Alert, Badge, PageHeader, SectionCard } from "@/components/ui";
import { SeletorTipoDemanda } from "@/components/capacidade/SeletorTipoDemanda";
import { SugestaoResponsavel } from "./SugestaoResponsavel";
import { MarcaPrioridade, MarcaStatus } from "./marcadores";
import { PedidoDoComercial } from "./PedidoDoComercial";
import { MetasDaTarefa } from "./MetasDaTarefa";
import { AnexosDaTarefa } from "./AnexosDaTarefa";
import type { AnexoTarefa } from "@/lib/tasks/anexos";
import type { HistoricoDaTarefa } from "@/lib/expediente/historico-tarefa";
import { comCategoria, comTipoDemanda, paraPayload, type FormState } from "./formulario";
import type { UsuarioDaLista } from "./TaskList";
import { bloqueioDaTransicao } from "@/lib/tasks/verificacao";
import { resolvedorDeNomes, type PessoaNome } from "@/lib/users/nomes";
import { catalogoDeTipos, horasParaMin, minParaHoras, useCapacidade } from "@/components/capacidade/comum";
import {
  CATEGORIAS_PADRAO_TAREFA,
  DEMANDANTES,
  PRIORIDADES,
  STATUS_TAREFA,
  demandanteLabel,
  prioridadeLabel,
  statusLabel,
  type Demandante,
  type Prioridade,
  type StatusTarefa,
  type Task,
} from "@/lib/tasks/types";

/**
 * Página de uma tarefa: dados, edição, comentários e exclusão.
 *
 * Tudo isso vivia dentro de uma linha expandida da tabela. Com a classificação
 * da demanda e a indicação de responsável somadas ao formulário, aquela linha
 * passou a ser a tela mais apertada do módulo — e é onde a tarefa é de fato
 * acompanhada. Segue o mesmo desenho de /aprovacoes/[id], que já era a página
 * de detalhe de orçamento.
 */

interface Usuario {
  email: string;
  name: string;
}

function formatDataHora(iso: string): string {
  const d = new Date(iso);
  return `${d.toLocaleDateString("pt-BR")} ${d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
}

function formatPrazo(data: string, hora: string): string {
  if (!data) return "—";
  const [y, m, d] = data.split("-");
  return `${d}/${m}/${y}${hora ? ` ${hora}` : ""}`;
}

function paraFormulario(t: Task): FormState {
  return {
    titulo: t.titulo,
    descricao: t.descricao,
    cliente: t.cliente ?? "",
    categoria: t.categoria ?? "",
    tipoDemanda: t.tipoDemanda ?? "",
    demandante: t.demandante || "operacional",
    responsavel: t.responsavel,
    prioridade: t.prioridade,
    prazoComercial: t.prazoComercial ?? "",
    prazoOperacional: t.prazoOperacional || t.prazo || "",
    horaComercial: t.horaComercial ?? "",
    horaOperacional: t.horaOperacional ?? "",
    estimativaHoras: minParaHoras(t.estimativaMin ?? 0),
  };
}

export function TarefaDetalhe({
  inicial,
  podeEditarCatalogo,
  usuario,
  metas,
  anexos,
  admin,
}: {
  inicial: Task;
  /** Os arquivos da tarefa, lidos no servidor junto com ela. */
  anexos: AnexoTarefa[];
  /** Administrador: pode excluir anexo enviado por outra pessoa. */
  admin: boolean;
  /** As metas do Expediente vinculadas à tarefa, já filtradas para quem está vendo. */
  metas: HistoricoDaTarefa;
  podeEditarCatalogo: boolean;
  /** Quem está vendo: decide o que o seletor oferece e se o painel de verificação tem botões. */
  usuario: UsuarioDaLista;
}) {
  const router = useRouter();
  // A lista repassa os filtros na query; voltar sem eles obrigaria a
  // refiltrar a cada tarefa editada.
  const voltarPara = urlDaLista(useSearchParams().toString());
  const { config: capacidade, setConfig } = useCapacidade();
  const [tarefa, setTarefa] = useState<Task>(inicial);
  const [editando, setEditando] = useState(false);
  /** Liga o botão do rodapé ao `<form>` da edição — ver o comentário no form. */
  const idFormulario = useId();
  const [form, setForm] = useState<FormState>(() => paraFormulario(inicial));
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  /** Quem saiu da equipe: só para o nome ("Nome (Desativado)"), nunca no seletor de responsável. */
  const [desativados, setDesativados] = useState<PessoaNome[]>([]);
  const [tarefas, setTarefas] = useState<Task[]>([]);
  const [comentario, setComentario] = useState("");
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  /** `null` = o formulário de devolução está fechado. */
  const [motivoDevolucao, setMotivoDevolucao] = useState<string | null>(null);

  /*
   * Só avisa quando há edição de fato. Usar `editando` sozinho cobraria
   * confirmação de quem abriu o formulário, não mexeu em nada e saiu — o aviso
   * que aparece à toa é o aviso que as pessoas aprendem a ignorar.
   */
  const alterado = editando && JSON.stringify(form) !== JSON.stringify(paraFormulario(tarefa));
  // O motivo da devolução também é texto que se perde ao sair da página.
  // Só enquanto o formulário está na tela: com a tarefa fora de "Concluída" ele
  // some, e um aviso sem nada visível para salvar só ensina a ignorar avisos.
  useAvisoNaoSalvo(alterado || (tarefa.status === "entregue" && !!motivoDevolucao?.trim()));

  useEffect(() => {
    (async () => {
      try {
        const [ru, rt] = await Promise.all([fetch("/api/usuarios"), fetch("/api/tarefas")]);
        const [du, dt] = await Promise.all([ru.json(), rt.json()]);
        setUsuarios(du.usuarios ?? []);
        setDesativados(du.desativados ?? []);
        setTarefas(dt.tasks ?? []);
      } catch {
        /* a indicação de responsável fica indisponível; a edição continua */
      }
    })();
  }, []);

  const nomeDe = useMemo(() => {
    const nome = resolvedorDeNomes({ usuarios, desativados });
    return (email: string) => nome(email) ?? (email || "—");
  }, [usuarios, desativados]);

  const clientes = useMemo(() => {
    const s = new Set<string>();
    tarefas.forEach((t) => t.cliente && s.add(t.cliente));
    return [...s].sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [tarefas]);

  const categorias = useMemo(() => {
    const s = new Set<string>(CATEGORIAS_PADRAO_TAREFA);
    for (const t of capacidade.tipos) if (t.categoria.trim()) s.add(t.categoria.trim());
    tarefas.forEach((t) => t.categoria && s.add(t.categoria));
    return [...s].sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [tarefas, capacidade.tipos]);

  /**
   * `manterEdicao`: numa mudança só de status (seletor, verificar), o que está
   * sendo digitado no formulário de edição não pode ser apagado pelos valores
   * gravados — o formulário não tem status, e nada ali mudou.
   */
  async function enviar(patch: Record<string, unknown>, { manterEdicao = false } = {}) {
    setSalvando(true);
    setErro(null);
    try {
      const res = await fetch(`/api/tarefas/${tarefa.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) {
        // 409: a tarefa mudou desde que a página abriu. Ela vem na resposta, e a
        // tela passa a mostrar o status de agora — não o que motivou o clique.
        if (res.status === 409 && data.task) setTarefa(data.task);
        throw new Error(data.error ?? "Falha ao salvar.");
      }
      setTarefa(data.task);
      if (!manterEdicao) setForm(paraFormulario(data.task));
      if (data.task.status !== "entregue") setMotivoDevolucao(null);
      return true;
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao salvar.");
      return false;
    } finally {
      setSalvando(false);
    }
  }

  async function comentar() {
    const texto = comentario.trim();
    if (!texto) return;
    setErro(null);
    try {
      const res = await fetch(`/api/tarefas/${tarefa.id}/comentarios`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texto }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao comentar.");
      setTarefa(data.task);
      setComentario("");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao comentar.");
    }
  }

  async function devolver() {
    const motivo = (motivoDevolucao ?? "").trim();
    setSalvando(true);
    setErro(null);
    try {
      const res = await fetch(`/api/tarefas/${tarefa.id}/devolver`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 409 && data.task) {
          setTarefa(data.task);
          setMotivoDevolucao(null);
        }
        throw new Error(data.error ?? "Falha ao devolver a tarefa.");
      }
      setTarefa(data.task);
      if (!editando) setForm(paraFormulario(data.task));
      setMotivoDevolucao(null);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao devolver a tarefa.");
    } finally {
      setSalvando(false);
    }
  }

  async function excluir() {
    if (!confirm(`Excluir a tarefa “${tarefa.titulo}”? A ação não pode ser desfeita.`)) return;
    setSalvando(true);
    try {
      const res = await fetch(`/api/tarefas/${tarefa.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Falha ao excluir.");
      router.refresh();
      router.push(voltarPara);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao excluir.");
      setSalvando(false);
    }
  }

  /** Cadastrar e remover tipo de demanda sem sair da tela. Ver `catalogoDeTipos`. */
  const catalogo = catalogoDeTipos(capacidade, setConfig);

  return (
    <div className="space-y-6">
      <PageHeader
        title={tarefa.titulo}
        subtitle={
          <>
            Criada por {nomeDe(tarefa.criadoPor)} em {formatDataHora(tarefa.criadoEm)} · Atualizada em{" "}
            {formatDataHora(tarefa.atualizadoEm)}
          </>
        }
        actions={
          <select
            aria-label="Status da tarefa"
            className="field-input !w-auto"
            value={tarefa.status}
            onChange={(e) => {
              const s = e.target.value;
              if (s === "concluida" && !confirm("Marcar como Concluída (verificada)? A tarefa sai da lista de ativas.")) return;
              enviar({ status: s, statusEsperado: tarefa.status }, { manterEdicao: editando });
            }}
          >
            {STATUS_TAREFA.map((s) => (
              <option key={s.value} value={s.value} disabled={!!bloqueioDaTransicao(tarefa, s.value, usuario)}>
                {s.label}
              </option>
            ))}
          </select>
        }
      />

      {erro && <Alert tone="red">{erro}</Alert>}

      {tarefa.status === "entregue" && (
        <Alert tone="indigo" titulo="Aguardando verificação.">
          {tarefa.entreguePor ? (
            <>
              {nomeDe(tarefa.entreguePor)} marcou como Concluída em {formatDataHora(tarefa.entregueEm)}.{" "}
            </>
          ) : (
            "Marcada como Concluída. "
          )}
          {usuario.podeVerificar
            ? "Confira a entrega: verifique para encerrar a tarefa, ou devolva ao responsável."
            : "Ela continua nas ativas até um administrador ou quem tem a permissão de verificar encerrá-la."}
          {usuario.podeVerificar && motivoDevolucao === null && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button type="button" className="btn-primary" disabled={salvando} onClick={() => enviar({ status: "concluida", statusEsperado: "entregue" }, { manterEdicao: editando })}>
                Marcar como verificada
              </button>
              <button type="button" className="btn-secondary" disabled={salvando} onClick={() => setMotivoDevolucao("")}>
                Devolver ao responsável
              </button>
            </div>
          )}
          {usuario.podeVerificar && motivoDevolucao !== null && (
            <form
              className="mt-3 space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void devolver();
              }}
            >
              <label className="field-label" htmlFor="motivo-devolucao">
                Motivo da devolução (opcional)
              </label>
              <textarea
                id="motivo-devolucao"
                className="field-input min-h-[80px]"
                autoFocus
                maxLength={2000}
                placeholder="O que falta ou precisa ser ajustado"
                value={motivoDevolucao}
                onChange={(e) => setMotivoDevolucao(e.target.value)}
              />
              <p className="hint">
                A tarefa volta para Em Andamento e o responsável é avisado. Se preenchido, o motivo fica nos comentários e vai no aviso.
              </p>
              <div className="flex flex-wrap gap-2">
                <button type="submit" className="btn-primary" disabled={salvando}>
                  Devolver
                </button>
                <button type="button" className="btn-secondary" disabled={salvando} onClick={() => setMotivoDevolucao(null)}>
                  Cancelar
                </button>
              </div>
            </form>
          )}
        </Alert>
      )}

      {tarefa.negociacaoId && (
        <PedidoDoComercial
          tarefaId={tarefa.id}
          negociacaoId={tarefa.negociacaoId}
          temServico={!!tarefa.serviceKey}
        />
      )}

      {!editando ? (
        <SectionCard
          title="Dados da tarefa"
          actions={
            <button className="btn-secondary" onClick={() => setEditando(true)}>
              Editar
            </button>
          }
        >
          <p className="mb-4 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">
            {tarefa.descricao || <span className="sem-valor italic">Sem descrição.</span>}
          </p>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Dado rotulo="Status">
              <MarcaStatus valor={tarefa.status} />
            </Dado>
            {tarefa.entreguePor && (
              <Dado rotulo="Entregue">
                {nomeDe(tarefa.entreguePor)} em {formatDataHora(tarefa.entregueEm)}
              </Dado>
            )}
            {tarefa.verificadaPor && (
              <Dado rotulo="Verificada">
                {nomeDe(tarefa.verificadaPor)} em {formatDataHora(tarefa.verificadaEm)}
              </Dado>
            )}
            <Dado rotulo="Prioridade">
              <MarcaPrioridade valor={tarefa.prioridade} />
            </Dado>
            <Dado rotulo="Responsável">{nomeDe(tarefa.responsavel)}</Dado>
            <Dado rotulo="Cliente">{tarefa.cliente || <span className="sem-valor">—</span>}</Dado>
            <Dado rotulo="Categoria">{tarefa.categoria || <span className="sem-valor">—</span>}</Dado>
            <Dado rotulo="Tipo de demanda">{tarefa.tipoDemanda || <span className="sem-valor">—</span>}</Dado>
            <Dado rotulo="Demandante">
              {demandanteLabel(tarefa.demandante) || <span className="sem-valor">—</span>}
            </Dado>
            <Dado rotulo="Estimativa">
              {tarefa.estimativaMin > 0 ? (
                `${minParaHoras(tarefa.estimativaMin)} h`
              ) : (
                <span className="sem-valor">não informada</span>
              )}
            </Dado>
            <Dado rotulo="Prazo comercial">{formatPrazo(tarefa.prazoComercial, tarefa.horaComercial)}</Dado>
            <Dado rotulo="Prazo operacional">
              {formatPrazo(tarefa.prazoOperacional || tarefa.prazo, tarefa.horaOperacional)}
            </Dado>
          </dl>
        </SectionCard>
      ) : (
        <form
          /* O id existe para "Salvar alterações" poder ficar FORA do form, na
             barra de ações do rodapé, junto de Cancelar e Excluir. O atributo
             `form` do botão faz o submit chegar aqui do mesmo jeito. */
          id={idFormulario}
          onSubmit={async (e) => {
            e.preventDefault();
            if (await enviar(paraPayload(form) as unknown as Record<string, unknown>)) setEditando(false);
          }}
          className="space-y-6"
        >
          <SectionCard title="Identificação">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
              <div className="sm:col-span-6">
                <label className="field-label" htmlFor="ed-titulo">Título *</label>
                <input id="ed-titulo" className="field-input" required value={form.titulo} onChange={(e) => setForm({ ...form, titulo: e.target.value })} />
              </div>
              <div className="sm:col-span-6">
                <label className="field-label" htmlFor="ed-descricao">Descrição</label>
                <textarea id="ed-descricao" className="field-input min-h-[90px]" value={form.descricao} onChange={(e) => setForm({ ...form, descricao: e.target.value })} />
              </div>
              <div className="sm:col-span-3">
                <label className="field-label" htmlFor="ed-cliente">Cliente</label>
                <Combobox id="ed-cliente" value={form.cliente} onChange={(v) => setForm({ ...form, cliente: v })} options={clientes} rotuloNovo="Novo cliente: “{v}”" />
              </div>
              <div className="sm:col-span-3">
                <label className="field-label" htmlFor="ed-demandante">Demandante</label>
                <select id="ed-demandante" className="field-input" value={form.demandante} onChange={(e) => setForm({ ...form, demandante: e.target.value as Demandante })}>
                  {DEMANDANTES.map((d) => (
                    <option key={d.value} value={d.value}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Classificação" subtitle="Define quanto tempo a demanda costuma levar.">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="ed-categoria">Categoria</label>
                <Combobox id="ed-categoria" value={form.categoria} onChange={(v) => setForm(comCategoria(form, v))} options={categorias} rotuloNovo="Nova categoria: “{v}”" />
              </div>
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="ed-tipo">Tipo de demanda</label>
                <SeletorTipoDemanda
                  id="ed-tipo"
                  categoria={form.categoria}
                  valor={form.tipoDemanda}
                  config={capacidade}
                  estimativaMin={horasParaMin(form.estimativaHoras)}
                  onEstimativaChange={(min) => setForm({ ...form, estimativaHoras: minParaHoras(min) })}
                  onAdicionarAoCatalogo={podeEditarCatalogo ? catalogo.adicionar : undefined}
                  onRemoverDoCatalogo={podeEditarCatalogo ? catalogo.remover : undefined}
                  onChange={(v) => setForm(comTipoDemanda(form, v, capacidade))}
                />
              </div>
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="ed-prioridade">Prioridade</label>
                <select id="ed-prioridade" className="field-input" value={form.prioridade} onChange={(e) => setForm({ ...form, prioridade: e.target.value as Prioridade })}>
                  {PRIORIDADES.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </SectionCard>

          <SectionCard title="Execução">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
              <div className="sm:col-span-2">
                <label className="field-label" htmlFor="ed-estimativa">Estimativa (h)</label>
                {/* Texto, não `type="number"`: o campo numérico descarta a
                    vírgula em silêncio, e "1,5" vira 15. */}
                <input id="ed-estimativa" inputMode="decimal" className="field-input tabular-nums" value={form.estimativaHoras} onChange={(e) => setForm({ ...form, estimativaHoras: e.target.value })} />
              </div>
              <div className="sm:col-span-4">
                <label className="field-label" htmlFor="ed-responsavel">Responsável</label>
                <select id="ed-responsavel" className="field-input" value={form.responsavel} onChange={(e) => setForm({ ...form, responsavel: e.target.value })}>
                  {!usuarios.some((u) => u.email === form.responsavel) && form.responsavel && (
                    <option value={form.responsavel}>{form.responsavel}</option>
                  )}
                  <option value="">Sem responsável</option>
                  {usuarios.map((u) => (
                    <option key={u.email} value={u.email}>
                      {u.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* A indicação só aparece quando ninguém está atribuído: é o caso
                  em que ela ajuda — redistribuir o que ficou parado. */}
              {!form.responsavel && (
                <div className="sm:col-span-6">
                  <SugestaoResponsavel
                    config={capacidade}
                    usuarios={usuarios}
                    tarefas={tarefas}
                    categoria={form.categoria}
                    tipoDemanda={form.tipoDemanda}
                    prioridade={form.prioridade}
                    estimativaMin={horasParaMin(form.estimativaHoras)}
                    responsavelEscolhido={form.responsavel}
                    ignorarTarefaId={tarefa.id}
                    onEscolher={(email, prazo) => setForm({ ...form, responsavel: email, prazoOperacional: prazo })}
                  />
                </div>
              )}

              <div className="sm:col-span-3">
                <label className="field-label" htmlFor="ed-prazo-com">Prazo comercial</label>
                <div className="flex gap-2">
                  <input id="ed-prazo-com" type="date" className="field-input min-w-0 flex-1" value={form.prazoComercial} onChange={(e) => setForm({ ...form, prazoComercial: e.target.value })} />
                  <input type="time" aria-label="Hora do prazo comercial" className="field-input min-w-0 flex-1" value={form.horaComercial} onChange={(e) => setForm({ ...form, horaComercial: e.target.value })} />
                </div>
              </div>
              <div className="sm:col-span-3">
                <label className="field-label" htmlFor="ed-prazo-op">Prazo operacional</label>
                <div className="flex gap-2">
                  <input id="ed-prazo-op" type="date" className="field-input min-w-0 flex-1" value={form.prazoOperacional} onChange={(e) => setForm({ ...form, prazoOperacional: e.target.value })} />
                  <input type="time" aria-label="Hora do prazo operacional" className="field-input min-w-0 flex-1" value={form.horaOperacional} onChange={(e) => setForm({ ...form, horaOperacional: e.target.value })} />
                </div>
              </div>
            </div>
          </SectionCard>

        </form>
      )}

      <MetasDaTarefa historico={metas} meEmail={usuario.email} />

      <AnexosDaTarefa tarefaId={tarefa.id} inicial={anexos} meEmail={usuario.email} admin={admin} nomeDe={nomeDe} />

      <SectionCard title={`Comentários (${tarefa.comentarios.length})`}>
        {tarefa.comentarios.length === 0 ? (
          <p className="hint">Nenhum comentário.</p>
        ) : (
          <ul className="space-y-2">
            {tarefa.comentarios.map((c) => (
              <li key={c.id} className="subcard !p-3">
                <span className="font-medium text-gta-navy dark:text-slate-100">{c.autor}</span>
                <span className="ml-2 hint">{formatDataHora(c.em)}</span>
                <p className="mt-0.5 whitespace-pre-wrap text-sm text-slate-700 dark:text-slate-300">{c.texto}</p>
              </li>
            ))}
          </ul>
        )}
        <form
          className="mt-3 flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            comentar();
          }}
        >
          <input
            aria-label="Novo comentário"
            className="field-input"
            placeholder="Escreva um comentário…"
            value={comentario}
            onChange={(e) => setComentario(e.target.value)}
          />
          <button type="submit" className="btn-secondary w-full sm:w-auto">
            Comentar
          </button>
        </form>
      </SectionCard>

      {/* Uma barra só, depois dos comentários: salvar/cancelar estavam ACIMA do
          card de comentários, longe de excluir, e a tela terminava com um botão
          vermelho solto. Agora as três ações da tarefa ficam juntas — as
          construtivas à esquerda, a destrutiva separada à direita. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          {editando && (
            <>
              <button type="submit" form={idFormulario} className="btn-primary" disabled={salvando}>
                {salvando ? "Salvando…" : "Salvar alterações"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  setForm(paraFormulario(tarefa));
                  setEditando(false);
                }}
              >
                Cancelar
              </button>
              {alterado && !salvando && <Badge tone="amber" dot>Alterações não salvas</Badge>}
            </>
          )}
        </div>
        <button type="button" className="btn-danger" onClick={excluir} disabled={salvando}>
          <Trash2 className="h-4 w-4" aria-hidden />
          Excluir tarefa
        </button>
      </div>
    </div>
  );
}

/** Par rótulo/valor somente leitura do `<dl>`. Não confundir com `<Campo>`, que
 *  é o par rótulo/controle dos formulários — daí o nome distinto. */
function Dado({ rotulo, children }: { rotulo: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="hint">{rotulo}</dt>
      <dd className="mt-0.5 text-slate-700 dark:text-slate-300">{children}</dd>
    </div>
  );
}
