"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Alert, Badge } from "@/components/ui";
import type { ResumoDaConversa } from "@/lib/proposta-ia/conversa/tipos";
import { Composer } from "./Composer";
import { enviarArquivo, type ConfigDoEnvio } from "./envio";

/** A mensagem que a tela inicial deixa para a conversa mandar assim que abrir. */
export const chaveDoPendente = (conversaId: string) => `proposta-conversa:pendente:${conversaId}`;

/** A pergunta antes de excluir uma conversa. O rascunho que foi para o configurador não sai junto: fica em Propostas. */
export function perguntaDeExclusao(titulo: string, noConfigurador: boolean): string {
  const oQueSai = noConfigurador
    ? "As mensagens e os arquivos desta conversa serão excluídos; o rascunho que foi para o configurador continua em Propostas."
    : "As mensagens, os arquivos e o rascunho da proposta desta conversa também serão excluídos.";
  return `Excluir a conversa "${titulo}"? ${oQueSai} Não é possível desfazer.`;
}

const quando = (iso: string) => {
  const d = new Date(iso);
  const hoje = new Date();
  const ontem = new Date(hoje.getTime() - 86_400_000);
  const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === hoje.toDateString()) return `Hoje, ${hora}`;
  if (d.toDateString() === ontem.toDateString()) return `Ontem, ${hora}`;
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" });
};

/**
 * A tela inicial da Proposta com IA, no desenho da tela inicial do Claude
 * (pedido do dono, 16/12/2026): uma saudação grande e a caixa de texto com o
 * "+" para anexar. A primeira mensagem abre a conversa (e reserva o número da
 * proposta). Embaixo, as conversas recentes de toda a equipe.
 */
export function Inicio({ primeiroNome }: { primeiroNome: string }) {
  const router = useRouter();
  const [conversas, setConversas] = useState<ResumoDaConversa[] | null>(null);
  const [busca, setBusca] = useState("");
  const [todas, setTodas] = useState(false);
  const [etapa, setEtapa] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [excluindo, setExcluindo] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/proposta-ia/conversas")
      .then((r) => r.json())
      .then((d) => setConversas(d.conversas ?? []))
      .catch(() => setConversas([]));
  }, []);

  const filtradas = useMemo(() => {
    const t = busca.trim().toLowerCase();
    const lista = conversas ?? [];
    return t ? lista.filter((c) => `${c.titulo} ${c.cliente} ${c.servico} ${c.criadoPorNome}`.toLowerCase().includes(t)) : lista;
  }, [conversas, busca]);

  async function comecar(texto: string, arquivos: File[]): Promise<boolean> {
    setErro(null);
    setEtapa("Abrindo a conversa…");
    try {
      const res = await fetch("/api/proposta-ia/conversas", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível abrir a conversa.");
      const id: string = data.conversa.id;
      const anexos: string[] = [];
      const falhas: string[] = [];
      if (arquivos.length) {
        const cfg = await fetch(`/api/proposta-ia/conversas/${id}/anexos`).then((r) => r.json());
        const envio: ConfigDoEnvio = cfg.envio;
        for (let i = 0; i < arquivos.length; i++) {
          setEtapa(`Enviando arquivo ${i + 1} de ${arquivos.length}…`);
          const r = await enviarArquivo(id, arquivos[i], envio);
          if ("anexo" in r) anexos.push(r.anexo.id);
          else falhas.push(r.erro);
        }
      }
      sessionStorage.setItem(chaveDoPendente(id), JSON.stringify({ texto, anexos, falhas }));
      router.push(`/nova/proposta-ia/${id}`);
      return true;
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível abrir a conversa.");
      setEtapa(null);
      return false;
    }
  }

  async function excluir(c: ResumoDaConversa) {
    if (!window.confirm(perguntaDeExclusao(c.titulo, Boolean(c.noConfigurador)))) return;
    setErroLista(null);
    setExcluindo(c.id);
    try {
      const res = await fetch(`/api/proposta-ia/conversas/${c.id}`, { method: "DELETE" });
      // 404: alguém excluiu antes; para a lista, dá no mesmo.
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? "Não foi possível excluir a conversa.");
      }
      setConversas((atual) => (atual ?? []).filter((x) => x.id !== c.id));
    } catch (e) {
      setErroLista(e instanceof Error ? e.message : "Não foi possível excluir a conversa.");
    } finally {
      setExcluindo(null);
    }
  }

  const mostrar = todas ? filtradas : filtradas.slice(0, 8);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <div className="flex flex-col items-center pt-10 text-center sm:pt-16">
        {/* eslint-disable-next-line @next/next/no-img-element -- ícone da marca, estático */}
        <img src="/brand/gta-icon.png" alt="" className="h-12 w-auto" />
        <h1 className="mt-5 font-serif text-3xl text-gta-navy sm:text-4xl dark:text-slate-100">O que vem a seguir, {primeiroNome}?</h1>
      </div>

      <div className="mt-8">
        <Composer
          grande
          autoFocus
          placeholder="Descreva a proposta ou faça uma pergunta"
          aoEnviar={comecar}
          bloqueado={etapa}
        />
        {erro && (
          <Alert tone="red" className="mt-3">
            {erro}
          </Alert>
        )}
      </div>

      <section className="mt-12" aria-labelledby="recentes">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="recentes" className="section-title">Conversas recentes</h2>
          {(conversas?.length ?? 0) > 0 && (
            <input
              type="search"
              className="field-input max-w-xs"
              placeholder="Buscar por referência ou cliente"
              aria-label="Buscar conversas"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
          )}
        </div>
        {erroLista && (
          <Alert tone="red" className="mt-3">
            {erroLista}
          </Alert>
        )}
        {conversas === null ? (
          <p className="mt-4 hint">Carregando…</p>
        ) : filtradas.length === 0 ? (
          <p className="mt-4 hint">{busca ? "Nenhuma conversa encontrada." : "Nenhuma conversa ainda."}</p>
        ) : (
          <ul className="mt-3 divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
            {mostrar.map((c) => (
              <li key={c.id} className="flex items-stretch">
                <Link href={`/nova/proposta-ia/${c.id}`} className="flex min-w-0 flex-1 items-start justify-between gap-3 px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-700/50">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-gta-navy dark:text-slate-100">{c.titulo}</p>
                    <p className="truncate text-sm text-slate-600 dark:text-slate-300">{[c.cliente, c.servico].filter(Boolean).join(" · ") || "Sem cliente ainda"}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      {c.criadoPorNome} · {quando(c.atualizadoEm)}
                    </p>
                  </div>
                  {c.enviada && (
                    <Badge tone="green" className="shrink-0">
                      Enviada
                    </Badge>
                  )}
                </Link>
                {c.podeExcluir && (
                  <button
                    type="button"
                    onClick={() => excluir(c)}
                    disabled={excluindo === c.id}
                    aria-label={`Excluir a conversa "${c.titulo}"`}
                    title="Excluir"
                    className="toque inline-flex w-11 shrink-0 items-center justify-center text-slate-500 transition hover:bg-red-50 hover:text-red-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-400/50 disabled:opacity-50 dark:text-slate-400 dark:hover:bg-red-900/20 dark:hover:text-red-300"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        {!todas && filtradas.length > 8 && (
          <button type="button" className="btn-link mt-3 text-sm" onClick={() => setTodas(true)}>
            Ver todas ({filtradas.length})
          </button>
        )}
      </section>
    </div>
  );
}
