"use client";

import { useEffect, useState } from "react";

import { Alert, Loading } from "@/components/ui";
import { Campo } from "@/components/Campo";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { lerParametro } from "@/lib/format";
type ParamKey =
  | "taxaForca" | "pisoForca"
  | "taxaIluminacao" | "pisoIluminacao"
  | "taxaTelecom" | "pisoTelecom"
  | "taxaRetrofit" | "pisoRetrofit"
  | "multIndustrial";
type Params = Record<ParamKey, number>;
/** Sem `kind`, o campo é quantia (R$/m², piso em R$). */
interface CampoDef { key: ParamKey; label: string; help?: string; kind?: "fator" }

/** Grupos (disciplina → taxa R$/m² + piso R$) + multiplicador. */
const GRUPOS: { titulo: string; campos: CampoDef[] }[] = [
  { titulo: "Força (tomadas)", campos: [{ key: "taxaForca", label: "R$/m²" }, { key: "pisoForca", label: "Piso (R$)" }] },
  { titulo: "Iluminação", campos: [{ key: "taxaIluminacao", label: "R$/m²" }, { key: "pisoIluminacao", label: "Piso (R$)" }] },
  { titulo: "Telecom / cabeamento", campos: [{ key: "taxaTelecom", label: "R$/m²" }, { key: "pisoTelecom", label: "Piso (R$)" }] },
  { titulo: "Retrofit / adequação", campos: [{ key: "taxaRetrofit", label: "R$/m²" }, { key: "pisoRetrofit", label: "Piso (R$)" }] },
];
const CAMPO_MULT: CampoDef = { key: "multIndustrial", label: "Multiplicador industrial", help: "Aplicado às disciplinas em edificação industrial (padrão 1,4).", kind: "fator" };
const CAMPOS: CampoDef[] = [...GRUPOS.flatMap((g) => g.campos), CAMPO_MULT];

// useGrouping:false: o campo mostra "2500", sem ponto de milhar, como o número é salvo.
const fmt = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 4, useGrouping: false });
function paraTexto(p: Params): Record<ParamKey, string> {
  const out = {} as Record<ParamKey, string>;
  for (const c of CAMPOS) out[c.key] = fmt(p[c.key]);
  return out;
}

export function ProjetoBtParamsForm({ onSaved }: { onSaved?: (p: Params) => void }) {
  const [texto, setTexto] = useState<Record<ParamKey, string> | null>(null);
  const [defaults, setDefaults] = useState<Params | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  /* Parâmetro de PREÇO: sair sem salvar deixa a proposta seguinte saindo
     com o valor antigo, sem nada na tela dizendo isso. */
  const edicao = useEdicaoPendente();
  const [status, setStatus] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    fetch("/api/projeto-bt/config").then((r) => r.json()).then((d) => {
      if (d.params) setTexto(paraTexto(d.params));
      if (d.defaults) setDefaults(d.defaults);
    }).catch(() => setErro("Falha ao carregar os parâmetros."));
  }, []);

  async function salvar() {
    if (!texto) return;
    setErro(null); setStatus(null);
    const valores = {} as Params;
    for (const c of CAMPOS) {
      const n = lerParametro(texto[c.key], c.kind ?? "quantia");
      if (!Number.isFinite(n)) { setErro(`Valor inválido em "${c.label}".`); return; }
      valores[c.key] = n;
    }
    setSalvando(true);
    try {
      const res = await fetch("/api/projeto-bt/config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(valores) });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Falha ao salvar.");
      setTexto(paraTexto(d.params));
      setStatus("Parâmetros salvos. Novos cálculos já usam estes valores.");
      onSaved?.(d.params as Params);
      edicao.marcarSalvo();
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao salvar.");
    } finally {
      setSalvando(false);
    }
  }

  if (!texto) return erro ? <Alert tone="red">{erro}</Alert> : <Loading>Carregando parâmetros…</Loading>;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {GRUPOS.map((g) => (
          <div key={g.titulo} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
            <p className="text-xs font-semibold text-gta-navy dark:text-slate-200">{g.titulo}</p>
            <div className="mt-2 grid grid-cols-2 gap-3">
              {g.campos.map((c) => (
                <Campo key={c.key} label={<>{c.label}</>}>
                  <input className="field-input" inputMode="decimal" value={texto[c.key]} onChange={(e) => { edicao.marcarEditado(); setTexto({ ...texto, [c.key]: e.target.value }); }} />
                </Campo>
              ))}
            </div>
          </div>
        ))}
      </div>
      <Campo className="sm:w-1/2" label={<>{CAMPO_MULT.label}</>} hint={<><p className="mt-1 hint">{CAMPO_MULT.help}</p></>}>
        <input className="field-input" inputMode="decimal" value={texto.multIndustrial} onChange={(e) => { edicao.marcarEditado(); setTexto({ ...texto, multIndustrial: e.target.value }); }} />
      </Campo>
      {erro && <Alert tone="red">{erro}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" onClick={salvar} disabled={salvando}>{salvando ? "Salvando…" : "Salvar parâmetros"}</button>
        {defaults && <button type="button" className="btn-secondary" onClick={() => { edicao.marcarEditado(); setTexto(paraTexto(defaults)); setStatus("Padrões restaurados — clique em Salvar."); }}>Restaurar padrões</button>}
        {status && <span className="text-sm text-green-600 dark:text-green-400">{status}</span>}
      </div>
    </div>
  );
}
