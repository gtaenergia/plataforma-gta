"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Alert } from "@/components/ui";
import { formatBRL } from "@/lib/format";
import type { ResumoSolar } from "@/lib/proposta-ia/preparo";

const MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
const LIGACAO: Record<string, string> = { mono: "Monofásica", bi: "Bifásica", tri: "Trifásica" };
const SUBGRUPO: Record<string, string> = { B1: "B1 — residencial", B2: "B2 — rural", B3: "B3 — demais classes" };

const kwh = (v: number) => `${v.toLocaleString("pt-BR")} kWh`;

/**
 * O que foi lido da fatura, para conferir antes de abrir o configurador Solar.
 * Os pontos de atenção vêm primeiro: é o que pode mudar o dimensionamento.
 */
export function ResumoDoPreparo({ resumo, destino }: { resumo: ResumoSolar; destino: string }) {
  const nao = <span className="sem-valor italic">não identificado</span>;
  const dados: [string, ReactNode][] = [
    ["Município do cálculo", resumo.municipio ? resumo.municipio : nao],
    ["Ligação", LIGACAO[resumo.tipoConexao] ?? nao],
    ["Distribuidora", resumo.distribuidora || nao],
    ["Subgrupo", SUBGRUPO[resumo.subgrupo] ?? nao],
    ["Tarifa com impostos", resumo.tarifaEnergia ? `R$ ${resumo.tarifaEnergia.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}/kWh` : nao],
    ["Folga sobre o consumo", resumo.margemSeguranca ? `${resumo.margemSeguranca}%` : "Nenhuma"],
    ["Telhado", resumo.tipoTelhado || <span className="sem-valor italic">padrão do configurador</span>],
    ["Valor do kit", resumo.valorKit ? formatBRL(resumo.valorKit) : <span className="sem-valor italic">informar no configurador</span>],
  ];

  return (
    <div className="space-y-6">
      <section className="section-card">
        <h2 className="section-title">Dados lidos para o configurador</h2>
        <p className="mt-1 subtitle">Confira antes de seguir. Tudo pode ser ajustado no configurador, que faz o dimensionamento, a simulação e o preço.</p>

        {resumo.observacoes.length > 0 && (
          <Alert tone="amber" titulo="Pontos para conferir" className="mt-4">
            <ul className="mt-1 list-disc space-y-1 pl-5">
              {resumo.observacoes.map((o, i) => (
                <li key={i}>{o}</li>
              ))}
            </ul>
          </Alert>
        )}

        <h3 className="mt-5 text-sm font-semibold text-gta-navy dark:text-slate-100">
          Consumo mensal{resumo.media ? <span className="font-normal text-slate-600 dark:text-slate-300"> · média de {kwh(resumo.media)}</span> : null}
        </h3>
        <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-12">
          {resumo.consumo.map((v, i) => {
            const estimado = resumo.estimados.includes(i);
            return (
              <div
                key={i}
                className={`rounded-md border px-2 py-1.5 text-center ${estimado ? "border-amber-300 bg-amber-50 dark:border-amber-600 dark:bg-amber-900/30" : "border-slate-200 dark:border-slate-700"}`}
              >
                <div className="text-xs text-slate-500 dark:text-slate-400">{MESES[i]}</div>
                <div className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{v === null ? "—" : v.toLocaleString("pt-BR")}</div>
                {estimado && <div className="text-[11px] text-amber-800 dark:text-amber-300">média</div>}
              </div>
            );
          })}
        </div>

        <dl className="mt-5 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          {dados.map(([rotulo, valor]) => (
            <div key={rotulo}>
              <dt className="text-xs text-slate-500 dark:text-slate-400">{rotulo}</dt>
              <dd className="mt-0.5 text-slate-800 dark:text-slate-100">{valor}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <Link href={destino} className="btn-primary">
          Abrir o configurador
        </Link>
        <p className="hint">No configurador, escolha o kit e informe o valor dele: a proposta sai com o preço, a economia e o retorno do investimento.</p>
      </div>
    </div>
  );
}
