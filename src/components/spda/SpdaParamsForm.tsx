"use client";

import { useEffect, useState } from "react";

import { Alert, Loading } from "@/components/ui";
import { Campo } from "@/components/Campo";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { lerParametro } from "@/lib/format";
type ParamKey = "valorPorBloco" | "precoPorM2" | "pisoMinimo" | "aliqImpostos";
type Params = Record<ParamKey, number>;
interface CampoDef { key: ParamKey; label: string; help: string; kind: "quantia" | "pct" }

const CAMPOS: CampoDef[] = [
  { key: "valorPorBloco", label: "Risco — R$ por bloco", help: "Gerenciamento de risco por estrutura (padrão CESSG: R$ 1.650)", kind: "quantia" },
  { key: "precoPorM2", label: "Projeto — R$ por m²", help: "Projeto de SPDA por m² de cobertura (padrão CESSG: R$ 3)", kind: "quantia" },
  { key: "pisoMinimo", label: "Piso mínimo (R$)", help: "Valor mínimo do projeto (risco + projeto), protege jobs pequenos", kind: "quantia" },
  { key: "aliqImpostos", label: "Impostos/NF (%)", help: "Alíquota sobre o faturamento (padrão 15%)", kind: "pct" },
];

// useGrouping:false: o campo mostra "2500", sem ponto de milhar, como o número é salvo.
const fmt = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 4, useGrouping: false });
function paraTexto(p: Params): Record<ParamKey, string> {
  const out = {} as Record<ParamKey, string>;
  for (const c of CAMPOS) out[c.key] = fmt(c.kind === "pct" ? p[c.key] * 100 : p[c.key]);
  return out;
}

export function SpdaParamsForm({ onSaved }: { onSaved?: (p: Params) => void }) {
  const [texto, setTexto] = useState<Record<ParamKey, string> | null>(null);
  const [defaults, setDefaults] = useState<Params | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  /* Parâmetro de PREÇO: sair sem salvar deixa a proposta seguinte saindo
     com o valor antigo, sem nada na tela dizendo isso. */
  const edicao = useEdicaoPendente();
  const [status, setStatus] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    fetch("/api/spda/config").then((r) => r.json()).then((d) => {
      if (d.params) setTexto(paraTexto(d.params));
      if (d.defaults) setDefaults(d.defaults);
    }).catch(() => setErro("Falha ao carregar os parâmetros."));
  }, []);

  async function salvar() {
    if (!texto) return;
    setErro(null); setStatus(null);
    const valores = {} as Params;
    for (const c of CAMPOS) {
      const n = lerParametro(texto[c.key], c.kind);
      if (!Number.isFinite(n)) { setErro(`Valor inválido em "${c.label}".`); return; }
      valores[c.key] = c.kind === "pct" ? n / 100 : n;
    }
    setSalvando(true);
    try {
      const res = await fetch("/api/spda/config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(valores) });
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
        {CAMPOS.map((c) => (
          <Campo key={c.key} label={<>{c.label}</>} hint={<><p className="mt-1 hint">{c.help}</p></>}>
            <input className="field-input" inputMode="decimal" value={texto[c.key]} onChange={(e) => { edicao.marcarEditado(); setTexto({ ...texto, [c.key]: e.target.value }); }} />
          </Campo>
        ))}
      </div>
      {erro && <Alert tone="red">{erro}</Alert>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" onClick={salvar} disabled={salvando}>{salvando ? "Salvando…" : "Salvar parâmetros"}</button>
        {defaults && <button type="button" className="btn-secondary" onClick={() => { edicao.marcarEditado(); setTexto(paraTexto(defaults)); setStatus("Padrões restaurados — clique em Salvar."); }}>Restaurar padrões</button>}
        {status && <span className="text-sm text-green-600 dark:text-green-400">{status}</span>}
      </div>
    </div>
  );
}
