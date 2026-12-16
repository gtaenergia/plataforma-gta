"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { urlDaLista } from "./filtros";
import { Alert, Loading, SectionCard } from "@/components/ui";
import { SeletorTipoDemanda } from "@/components/capacidade/SeletorTipoDemanda";
import { Combobox } from "@/components/Combobox";
import { SugestaoResponsavel } from "./SugestaoResponsavel";
import { SeletorDeAnexos } from "./SeletorDeAnexos";
import { enviarAnexo } from "./anexos-cliente";
import { FORM_VAZIO, comCategoria, comTipoDemanda, paraPayload, type FormState } from "./formulario";
import { catalogoDeTipos, horasParaMin, minParaHoras, useCapacidade } from "@/components/capacidade/comum";
import {
  CATEGORIAS_PADRAO_TAREFA,
  DEMANDANTES,
  PRIORIDADES,
  type Demandante,
  type Prioridade,
  type Task,
} from "@/lib/tasks/types";

/**
 * Abertura de tarefa em página própria.
 *
 * Vivia embutido acima da lista e chegou a 720 px no desktop e 1.428 px no
 * celular — 1,8 tela, empurrando a lista para baixo e fazendo quem preenchia
 * perder a referência de onde estava.
 *
 * As três seções seguem a ORDEM DAS DECISÕES, não uma divisão estética: a
 * classificação determina a estimativa, a estimativa determina quem tem folga,
 * e só então faz sentido escolher responsável e prazo. Numa grade plana de onze
 * campos esse encadeamento não se lê.
 */

interface Usuario {
  email: string;
  name: string;
}

export function NovaTarefaForm({ podeEditarCatalogo }: { podeEditarCatalogo: boolean }) {
  const router = useRouter();
  // A lista repassa os filtros na query; voltar sem eles obrigaria a
  // refiltrar a cada tarefa editada.
  const voltarPara = urlDaLista(useSearchParams().toString());
  const { config: capacidade, setConfig } = useCapacidade();
  const [form, setForm] = useState<FormState>(FORM_VAZIO);
  const [tarefas, setTarefas] = useState<Task[]>([]);
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [criadas, setCriadas] = useState<string[]>([]);
  /** Os arquivos escolhidos: vão para a tarefa logo depois que ela é criada. */
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [recusaDeArquivo, setRecusaDeArquivo] = useState<string | null>(null);
  const [enviandoAnexos, setEnviandoAnexos] = useState<{ atual: number; total: number } | null>(null);
  /** A tarefa foi criada, mas algum arquivo não entrou: diz qual e leva até ela. */
  const [anexosQueFaltaram, setAnexosQueFaltaram] = useState<{ tarefaId: string; titulo: string; erros: string[] } | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const [rt, ru] = await Promise.all([fetch("/api/tarefas"), fetch("/api/usuarios")]);
        const [dt, du] = await Promise.all([rt.json(), ru.json()]);
        setTarefas(dt.tasks ?? []);
        setUsuarios(du.usuarios ?? []);
      } catch {
        setErro("Falha ao carregar os dados da equipe. A indicação de responsável fica indisponível.");
      } finally {
        setCarregando(false);
      }
    })();
  }, []);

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
   * Cadastra (e remove) o tipo sem sair da tela. O catálogo cresce pelo uso
   * real, em vez de exigir uma ida à tela de planejamento a cada demanda
   * específica — que era o atrito relatado.
   */
  const catalogo = catalogoDeTipos(capacidade, setConfig);

  async function criar(continuar: boolean) {
    setSalvando(true);
    setErro(null);
    setAnexosQueFaltaram(null);
    try {
      const res = await fetch("/api/tarefas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...paraPayload(form), status: "afazer" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao criar a tarefa.");

      // Os anexos vão depois que a tarefa existe, um por vez.
      const erros: string[] = [];
      for (let i = 0; i < arquivos.length; i++) {
        setEnviandoAnexos({ atual: i + 1, total: arquivos.length });
        const r = await enviarAnexo(data.task.id, arquivos[i]);
        if ("erro" in r) erros.push(r.erro);
      }
      setEnviandoAnexos(null);
      setArquivos([]);
      setRecusaDeArquivo(null);
      if (erros.length) {
        // A tarefa já existe: o formulário recomeça (criar de novo a duplicaria)
        // e o aviso leva até ela para anexar o que faltou.
        setTarefas((prev) => [...prev, data.task]);
        setForm((f) => ({ ...FORM_VAZIO, cliente: f.cliente, categoria: f.categoria, demandante: f.demandante }));
        setAnexosQueFaltaram({ tarefaId: data.task.id, titulo: data.task.titulo, erros });
        return;
      }

      if (!continuar) {
        // `refresh` antes de navegar: sem ele a lista volta do cache do
        // roteador e a tarefa recém-criada demora a aparecer.
        router.refresh();
        router.push(voltarPara);
        return;
      }
      // Em lote (a demanda da reunião de segunda vira várias tarefas), a
      // tarefa criada precisa entrar na conta da próxima: sem isso a segunda
      // tarefa seria indicada como se a primeira não existisse.
      setTarefas((prev) => [...prev, data.task]);
      setCriadas((prev) => [...prev, data.task.titulo]);
      setForm((f) => ({ ...FORM_VAZIO, cliente: f.cliente, categoria: f.categoria, demandante: f.demandante }));
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao criar a tarefa.");
    } finally {
      setSalvando(false);
      setEnviandoAnexos(null);
    }
  }

  if (carregando) return <Loading />;

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        criar(false);
      }}
    >
      {erro && <Alert tone="red">{erro}</Alert>}
      {anexosQueFaltaram && (
        <Alert tone="amber" titulo={`A tarefa “${anexosQueFaltaram.titulo}” foi criada, mas nem todos os arquivos foram anexados.`}>
          <ul className="list-disc pl-4">
            {anexosQueFaltaram.erros.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          <Link href={`/tarefas/${anexosQueFaltaram.tarefaId}`} className="mt-1 inline-block underline">
            Abrir a tarefa para anexar de novo
          </Link>
        </Alert>
      )}
      {criadas.length > 0 && (
        <Alert tone="green" titulo={`${criadas.length} ${criadas.length === 1 ? "tarefa criada" : "tarefas criadas"}.`}>
          {criadas.slice(-3).reverse().join(" · ")}
        </Alert>
      )}

      <SectionCard title="Identificação" subtitle="O que precisa ser feito e para qual cliente.">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <div className="sm:col-span-6">
            <label className="field-label" htmlFor="nt-titulo">Título *</label>
            <input
              id="nt-titulo"
              className="field-input"
              required
              autoFocus
              value={form.titulo}
              onChange={(e) => setForm({ ...form, titulo: e.target.value })}
              placeholder="Ex.: Elaborar orçamento da usina do galpão"
            />
          </div>
          <div className="sm:col-span-6">
            <label className="field-label" htmlFor="nt-descricao">Descrição</label>
            <textarea
              id="nt-descricao"
              className="field-input min-h-[90px]"
              value={form.descricao}
              onChange={(e) => setForm({ ...form, descricao: e.target.value })}
              placeholder="Contexto, referências, o que já foi combinado com o cliente."
            />
          </div>
          <div className="sm:col-span-6">
            <SeletorDeAnexos arquivos={arquivos} onChange={setArquivos} onRecusa={setRecusaDeArquivo} desabilitado={salvando} />
            {recusaDeArquivo && <p className="mt-1 text-sm text-red-600 dark:text-red-400">{recusaDeArquivo}</p>}
          </div>
          <div className="sm:col-span-3">
            <label className="field-label" htmlFor="nt-cliente">Cliente</label>
            <Combobox
              id="nt-cliente"
              value={form.cliente}
              onChange={(v) => setForm({ ...form, cliente: v })}
              options={clientes}
              placeholder="Ex.: CPDF, Fazenda Rio Doce…"
              rotuloNovo="Novo cliente: “{v}”"
            />
          </div>
          <div className="sm:col-span-3">
            <label className="field-label" htmlFor="nt-demandante">Demandante</label>
            <select
              id="nt-demandante"
              className="field-input"
              value={form.demandante}
              onChange={(e) => setForm({ ...form, demandante: e.target.value as Demandante })}
            >
              {DEMANDANTES.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Classificação"
        subtitle="Define quanto tempo a demanda costuma levar. É daqui que sai a estimativa."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className="field-label" htmlFor="nt-categoria">Categoria</label>
            <Combobox
              id="nt-categoria"
              value={form.categoria}
              onChange={(v) => setForm(comCategoria(form, v))}
              options={categorias}
              placeholder="Ex.: Orçamentos"
              rotuloNovo="Nova categoria: “{v}”"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="field-label" htmlFor="nt-tipo">Tipo de demanda</label>
            <SeletorTipoDemanda
              id="nt-tipo"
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
            <label className="field-label" htmlFor="nt-prioridade">Prioridade</label>
            <select
              id="nt-prioridade"
              className="field-input"
              value={form.prioridade}
              onChange={(e) => setForm({ ...form, prioridade: e.target.value as Prioridade })}
            >
              {PRIORIDADES.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
            <p className="hint mt-1">Prioridade alta passa à frente das demais na fila.</p>
          </div>
        </div>
      </SectionCard>

      <SectionCard
        title="Execução"
        subtitle="Quanto tempo leva, quem tem disponibilidade e para quando fica pronta."
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className="field-label" htmlFor="nt-estimativa">Estimativa (h)</label>
            <input
              id="nt-estimativa"
              // Texto, não `type="number"`: o campo numérico descarta a
              // vírgula em silêncio, e "1,5" vira 15 — dez vezes a estimativa.
              inputMode="decimal"
              className="field-input tabular-nums"
              value={form.estimativaHoras}
              onChange={(e) => setForm({ ...form, estimativaHoras: e.target.value })}
              placeholder="Ex.: 4"
            />
          </div>
          <div className="sm:col-span-4">
            <label className="field-label" htmlFor="nt-responsavel">Responsável *</label>
            <select
              id="nt-responsavel"
              className="field-input"
              required
              value={form.responsavel}
              onChange={(e) => setForm({ ...form, responsavel: e.target.value })}
            >
              <option value="">Selecione...</option>
              {usuarios.map((u) => (
                <option key={u.email} value={u.email}>
                  {u.name}
                </option>
              ))}
            </select>
          </div>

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
              onEscolher={(email, prazo) => setForm({ ...form, responsavel: email, prazoOperacional: prazo })}
            />
          </div>

          <div className="sm:col-span-3">
            <label className="field-label" htmlFor="nt-prazo-com">Prazo comercial</label>
            <div className="flex gap-2">
              <input
                id="nt-prazo-com"
                type="date"
                className="field-input min-w-0 flex-1"
                value={form.prazoComercial}
                onChange={(e) => setForm({ ...form, prazoComercial: e.target.value })}
              />
              <input
                type="time"
                aria-label="Hora do prazo comercial"
                className="field-input min-w-0 flex-1"
                value={form.horaComercial}
                onChange={(e) => setForm({ ...form, horaComercial: e.target.value })}
              />
            </div>
          </div>
          <div className="sm:col-span-3">
            <label className="field-label" htmlFor="nt-prazo-op">Prazo operacional</label>
            <div className="flex gap-2">
              <input
                id="nt-prazo-op"
                type="date"
                className="field-input min-w-0 flex-1"
                value={form.prazoOperacional}
                onChange={(e) => setForm({ ...form, prazoOperacional: e.target.value })}
              />
              <input
                type="time"
                aria-label="Hora do prazo operacional"
                className="field-input min-w-0 flex-1"
                value={form.horaOperacional}
                onChange={(e) => setForm({ ...form, horaOperacional: e.target.value })}
              />
            </div>
          </div>
        </div>
      </SectionCard>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-primary" disabled={salvando}>
          {enviandoAnexos ? `Enviando anexos ${enviandoAnexos.atual} de ${enviandoAnexos.total}…` : salvando ? "Salvando…" : "Criar tarefa"}
        </button>
        {/* A demanda chega em bloco na reunião de segunda. Sem este botão,
            cada tarefa custaria uma ida e volta à lista. */}
        <button type="button" className="btn-secondary" disabled={salvando} onClick={() => criar(true)}>
          Criar e abrir outra
        </button>
        <button type="button" className="btn-ghost" onClick={() => router.push(voltarPara)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
