"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Download, FileText, X } from "lucide-react";
import { Alert, Loading, SectionCard } from "@/components/ui";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { addDias, segundaDaSemana, ymdLocal } from "./comum";
import type { RelatorioDaLista } from "./exportarSemana";

/**
 * O relatório da semana em PDF, na aba Relatórios: um botão gera o relatório
 * com a situação atual, e a lista guarda os já gerados para baixar de novo.
 *
 * Antes, o PDF da equipe só saía por Metas do dia → Toda a equipe → Exportar
 * PDF, e nada ficava guardado: quem quisesse o relatório de segunda-feira tinha
 * de achar o arquivo no computador. Aqui, quem acompanha a equipe gera o da
 * equipe num toque, sem trocar o filtro de pessoa.
 */
export function RelatoriosGerados({
  meEmail, podeVerEquipe, usuarioSelecionado, nomeDe, tarefas,
}: {
  meEmail: string;
  podeVerEquipe: boolean;
  /** O filtro de pessoa do topo: um e-mail, ou "todos". */
  usuarioSelecionado: string;
  nomeDe: (email: string) => string;
  tarefas: { id: string; titulo: string }[];
}) {
  const [segunda, setSegunda] = useState(() => segundaDaSemana(new Date()));
  const semana = ymdLocal(segunda);
  const semanaCorrente = semana === ymdLocal(segundaDaSemana(new Date()));
  const periodo = `${fmtDiaMes(semana)} a ${fmtDiaMes(somarDias(semana, 6))}`;

  const [lista, setLista] = useState<RelatorioDaLista[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  /** O que está em curso: "gerar:<usuario>", "baixar:<id>" ou "excluir:<id>". */
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await fetch("/api/expediente/relatorios");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível carregar os relatórios.");
      setLista(data.relatorios ?? []);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível carregar os relatórios.");
    } finally {
      setCarregando(false);
    }
  }, []);
  useEffect(() => {
    carregar();
  }, [carregar]);

  async function gerar(usuario: string) {
    setOcupado(`gerar:${usuario}`);
    setErro(null);
    setAviso(null);
    try {
      const m = await import("./exportarSemana");
      const guardado = await m.exportarSemanaPdf({ segunda: semana, usuario, nomeDe, tarefas });
      if (guardado) {
        setLista((l) => [guardado, ...l]);
        setAviso("Relatório gerado. O PDF foi baixado e ficou guardado na lista.");
      } else {
        setAviso("O PDF foi gerado e baixado, mas não pôde ser guardado na lista.");
      }
    } catch (e) {
      console.error(e);
      setErro(e instanceof Error && e.message ? e.message : "Não foi possível gerar o relatório.");
    } finally {
      setOcupado(null);
    }
  }

  async function baixar(r: RelatorioDaLista) {
    setOcupado(`baixar:${r.id}`);
    setErro(null);
    setAviso(null);
    try {
      const m = await import("./exportarSemana");
      await m.baixarRelatorioGerado(r.id);
    } catch (e) {
      console.error(e);
      setErro(e instanceof Error && e.message ? e.message : "Não foi possível baixar o relatório.");
    } finally {
      setOcupado(null);
    }
  }

  async function excluir(r: RelatorioDaLista) {
    if (!confirm(`Excluir o relatório “${r.titulo} — ${r.alvo}”, de ${r.situacaoEm}?`)) return;
    setOcupado(`excluir:${r.id}`);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(`/api/expediente/relatorios/${r.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível excluir o relatório.");
      setLista((l) => l.filter((x) => x.id !== r.id));
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível excluir o relatório.");
    } finally {
      setOcupado(null);
    }
  }

  /**
   * Quem acompanha a equipe gera o da equipe sem mexer no filtro; o segundo
   * botão é o da pessoa que o filtro mostra (ele mesmo, por padrão). Sem a
   * permissão, só existe o próprio relatório.
   */
  const pessoa = usuarioSelecionado === "todos" ? meEmail : usuarioSelecionado;
  const rotuloPessoa = pessoa === meEmail ? "Gerar o meu relatório" : `Gerar o relatório de ${nomeDe(pessoa)}`;
  const gerando = (usuario: string) => ocupado === `gerar:${usuario}`;

  return (
    <SectionCard
      title="Relatório da semana"
      subtitle="O PDF com o planejado e o que foi feito até o momento da geração. Cada relatório gerado fica guardado na lista abaixo."
    >
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="icon-btn" onClick={() => setSegunda((d) => addDias(d, -7))} aria-label="Semana anterior">
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <span className="text-sm font-medium text-gta-navy dark:text-slate-100">Semana de {periodo}</span>
          <button type="button" className="icon-btn" onClick={() => setSegunda((d) => addDias(d, 7))} aria-label="Próxima semana">
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
          {!semanaCorrente && (
            <button type="button" className="btn-link text-xs" onClick={() => setSegunda(segundaDaSemana(new Date()))}>Esta semana</button>
          )}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          {podeVerEquipe ? (
            <>
              <button type="button" className="btn-secondary" onClick={() => gerar(pessoa)} disabled={ocupado !== null} aria-busy={gerando(pessoa)}>
                {gerando(pessoa) ? "Gerando…" : rotuloPessoa}
              </button>
              <button type="button" className="btn-primary" onClick={() => gerar("todos")} disabled={ocupado !== null} aria-busy={gerando("todos")}>
                <Download className="h-4 w-4" aria-hidden /> {gerando("todos") ? "Gerando…" : "Gerar relatório atual da equipe"}
              </button>
            </>
          ) : (
            <button type="button" className="btn-primary" onClick={() => gerar(meEmail)} disabled={ocupado !== null} aria-busy={gerando(meEmail)}>
              <Download className="h-4 w-4" aria-hidden /> {gerando(meEmail) ? "Gerando…" : "Gerar relatório atual"}
            </button>
          )}
        </div>
      </div>

      {erro && <Alert tone="red" className="mt-4">{erro}</Alert>}
      <p className="mt-3 text-sm text-slate-700 dark:text-slate-300" role="status" aria-live="polite">{aviso}</p>

      <h3 className="mt-2 text-sm font-semibold text-gta-navy dark:text-slate-100">Relatórios gerados</h3>
      {carregando ? (
        <Loading />
      ) : lista.length === 0 ? (
        <p className="mt-2 hint">Nenhum relatório gerado ainda. O primeiro aparece aqui assim que for gerado.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {lista.map((r) => (
            <li key={r.id} className="subcard !p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-2.5">
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                  <div className="min-w-0">
                    <p className="font-medium text-gta-navy dark:text-slate-100">{r.titulo} · {r.alvo}</p>
                    <p className="hint">Situação em {r.situacaoEm} · gerado por {r.geradoPorNome || r.geradoPor}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    className="btn-secondary !py-1.5 text-xs"
                    onClick={() => baixar(r)}
                    disabled={ocupado !== null}
                    aria-label={`Baixar o PDF: ${r.titulo}, ${r.alvo}, situação em ${r.situacaoEm}`}
                  >
                    <Download className="h-4 w-4" aria-hidden /> {ocupado === `baixar:${r.id}` ? "Gerando…" : "Baixar PDF"}
                  </button>
                  {r.podeExcluir && (
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => excluir(r)}
                      disabled={ocupado !== null}
                      aria-label={`Excluir o relatório: ${r.titulo}, ${r.alvo}, situação em ${r.situacaoEm}`}
                      title="Excluir o relatório"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}
