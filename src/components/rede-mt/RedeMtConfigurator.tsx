"use client";

import { ClienteInput } from "@/components/clientes/ClienteInput";
import { BotoesGerar } from "@/components/documento/BotoesGerar";
import { entregarDocumento, MENSAGEM_PDF, type FormatoDocumento } from "@/lib/documento/entregar";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { X } from "lucide-react";
import { RedeMtParamsForm } from "./RedeMtParamsForm";
import { CondicoesPagamento, montarFormaPagamento, COND_PADRAO, type CondPag } from "@/components/CondicoesPagamento";
import { BaixarPlanilhaButton } from "@/components/BaixarPlanilhaButton";
import { Alert, Kpi } from "@/components/ui";
import { Campo } from "@/components/Campo";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { DetalhamentoPreco, EquipeResponsavelCard, useEquipeResponsavel, type EquipeSalva } from "@/components/equipe/EquipeResponsavel";
import { precoInformado } from "@/lib/propostas/rascunho";
import { parseBR } from "@/lib/format";

const nf = (v: number, d = 2) =>
  (Number.isFinite(v) ? v : 0).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = (v: number) => "R$ " + nf(v, 2);

const HOJE = new Date().toISOString().slice(0, 10);

interface Form {
  clienteNome: string;
  cidadeUf: string;
  localAtividade: string;
  referenciaSeq: number;
  dataEmissao: string;
  validadeDias: number;
  formaPagamento: string;
  extensao: string;
  tensao: string;
  custoProjeto: string;
  custoExecucao: string;
  valorProjeto: string;
  valorExecucao: string;
  objeto: string;
  prazoExecucao: string;
  observacoesExtra: string;
}

const OBJETO_PADRAO =
  "Serviços de engenharia para rede de distribuição em média e baixa tensão, contemplando o projeto executivo (e a execução, quando aplicável) conforme os padrões da concessionária e as normas técnicas vigentes.";
const OBS_PADRAO = [
  "Serviços conforme normas técnicas vigentes e padrões da concessionária.",
  "Materiais e equipamentos principais faturados diretamente ao cliente na execução.",
  "Aprovação e energização sujeitas à concessionária.",
];

const FORM_INICIAL: Form = {
  clienteNome: "", cidadeUf: "", localAtividade: "", referenciaSeq: 1, dataEmissao: HOJE, validadeDias: 20, formaPagamento: "A combinar",
  extensao: "", tensao: "13,8 kV",
  custoProjeto: "", custoExecucao: "",
  valorProjeto: "0", valorExecucao: "0",
  objeto: OBJETO_PADRAO, prazoExecucao: "45 a 90 dias", observacoesExtra: OBS_PADRAO.join("\n"),
};

interface Preco {
  custoProjeto: number; custoProjetoSemEquipe: number; custoEquipe: number; faturamentoProjetoSemEquipe: number; faturamentoProjeto: number; impostosProjeto: number; lucroProjeto: number; margemProjeto: number; fatorKProjeto: number;
  custoExecucao: number; faturamentoExecucao: number; impostosExecucao: number; lucroExecucao: number; margemExecucao: number; fatorKExecucao: number;
  faturamentoTotal: number;
}

/** Linha da composição de custo: etapa + descrição + qtd × valor unitário. */
type CustoRow = { etapa: "projeto" | "execucao"; descricao: string; qtd: string; valorUnit: string };
const CUSTO_ROWS_PADRAO: CustoRow[] = [
  { etapa: "projeto", descricao: "Projeto executivo da rede (dimensionamento, pranchas, memoriais, ART)", qtd: "1", valorUnit: "" },
  { etapa: "execucao", descricao: "Postes, estruturas, cabos, proteções e aterramento", qtd: "1", valorUnit: "" },
  { etapa: "execucao", descricao: "Mão de obra e comissionamento", qtd: "1", valorUnit: "" },
];

export function RedeMtConfigurator({ propostaId, criadoPor }: { propostaId?: string; criadoPor?: string }) {
  // Fator K: as horas da GTA entram no custo do PROJETO e o preço sobe.
  const equipe = useEquipeResponsavel({ servicoKey: "rede-mt", criadoPor });
  /** O tempo de montar ESTA proposta — existe mesmo se não fechar. */
  const equipeOrc = useEquipeResponsavel({ servicoKey: "rede-mt", criadoPor, escopo: "orcamento" });
  // As duas frentes somadas entram no custo do PROJETO, antes do Fator K.
  const custoEquipeTotal = equipe.custoEquipe + equipeOrc.custoEquipe;
  const router = useRouter();
  const [form, setForm] = useState<Form>(FORM_INICIAL);
  const [cond, setCond] = useState<CondPag>(COND_PADRAO);
  const [custoRows, setCustoRows] = useState<CustoRow[]>(CUSTO_ROWS_PADRAO);
  const [preco, setPreco] = useState<Preco | null>(null);
  const [params, setParams] = useState<{ fatorKProjeto: number; nfProjeto: number; fatorKExecucao: number; nfExecucao: number } | null>(null);
  const [recalcNonce, setRecalcNonce] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [formato, setFormato] = useState<FormatoDocumento>("docx");
  const [savedId, setSavedId] = useState<string | undefined>(propostaId);
  const precoTocado = useRef(false);

  /** Aviso de saída com edição pendente. Ver `useEdicaoPendente`. */
  const edicao = useEdicaoPendente();

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    // `set` é edição de gente; o preenchimento automático usa `setForm` direto
    // e não marca — senão a tela nasceria "suja" só de carregar.
    edicao.marcarEditado();
    setForm((f) => ({ ...f, [k]: v }));
  };
  const aplicarParams = () => { precoTocado.current = false; setRecalcNonce((n) => n + 1); };
  // Composição de custo editável: as somas por etapa viram o custo → Fator K.
  const setRow = (i: number, patch: Partial<CustoRow>) => { precoTocado.current = false; setCustoRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); };
  const addRow = () => setCustoRows((rs) => [...rs, { etapa: "execucao", descricao: "", qtd: "1", valorUnit: "" }]);
  const removeRow = (i: number) => { precoTocado.current = false; setCustoRows((rs) => rs.filter((_, j) => j !== i)); };
  const rowTotal = (r: CustoRow) => parseBR(r.qtd) * parseBR(r.valorUnit);
  const custoProjeto = custoRows.filter((r) => r.etapa === "projeto").reduce((s, r) => s + rowTotal(r), 0);
  const custoExecucao = custoRows.filter((r) => r.etapa === "execucao").reduce((s, r) => s + rowTotal(r), 0);

  useEffect(() => {
    if (propostaId) {
      fetch(`/api/propostas/${propostaId}`).then((r) => r.json()).then((d) => {
        if (d.proposta?.dados) {
          const dados = d.proposta.dados as Partial<Form> & { cond?: CondPag; custoRows?: CustoRow[]; equipeGta?: unknown; equipeOrcamento?: unknown };
          setForm({ ...FORM_INICIAL, ...dados });
          // Só preço salvo trava a sugestão. Ver `precoInformado`.
          precoTocado.current = precoInformado(dados.valorProjeto, dados.valorExecucao);
          if (!precoTocado.current) setRecalcNonce((n) => n + 1);
          if (dados.equipeGta) equipe.restaurar(dados.equipeGta as EquipeSalva); if (dados.equipeOrcamento) equipeOrc.restaurar(dados.equipeOrcamento as EquipeSalva);  if (dados.cond) setCond(dados.cond as CondPag); if (Array.isArray(dados.custoRows) && dados.custoRows.length) setCustoRows(dados.custoRows);
        }
      }).catch(() => {});
    } else {
      fetch("/api/propostas/proximo?serviceKey=rede-mt").then((r) => r.json()).then((d) => {
        if (d.seq) setForm((f) => ({ ...f, referenciaSeq: d.seq }));
      }).catch(() => {});
    }
  }, [propostaId]);

  // `custoEquipe` na chave: trocar o responsável precisa refazer o preço.
  const calcKey = JSON.stringify([custoProjeto, custoExecucao, custoEquipeTotal, recalcNonce]);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(async () => {
      try {
        const res = await fetch("/api/rede-mt/calcular", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ custoProjeto, custoExecucao, custoEquipe: custoEquipeTotal }),
        });
        if (res.ok) {
          const d = await res.json();
          setPreco(d.preco);
          if (d.params) setParams(d.params);
          if (!precoTocado.current) setForm((f) => ({ ...f, valorProjeto: nf(d.preco.faturamentoProjeto, 2), valorExecucao: nf(d.preco.faturamentoExecucao, 2) }));
        }
      } catch { /* ignora */ }
    }, 300);
    return () => { if (debounce.current) clearTimeout(debounce.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calcKey]);

  const valorProjeto = parseBR(form.valorProjeto);
  const valorExecucao = parseBR(form.valorExecucao);
  const totalCliente = valorProjeto + valorExecucao;
  const suf = form.extensao.trim() ? ` (${form.extensao.trim()}${form.tensao.trim() ? `, ${form.tensao.trim()}` : ""})` : (form.tensao.trim() ? ` (${form.tensao.trim()})` : "");

  function montarItens() {
    const itens: { descricao: string; valor: string; condicao: string }[] = [];
    if (valorProjeto > 0) {
      itens.push({
        descricao: `Projeto executivo de rede de distribuição MT/BT${suf}, com dimensionamentos, diagramas, memoriais, lista de materiais, ART e acompanhamento da aprovação junto à concessionária`,
        valor: nf(valorProjeto, 2),
        condicao: "",
      });
    }
    if (valorExecucao > 0) {
      itens.push({
        descricao: `Execução da rede de distribuição MT/BT${suf}: postes, estruturas, cabos, proteções, aterramento e comissionamento — materiais e equipamentos principais faturados diretamente ao cliente`,
        valor: nf(valorExecucao, 2),
        condicao: "",
      });
    }
    return itens;
  }

  function montarObservacoes() {
    return form.observacoesExtra.split("\n").filter((l) => l.trim());
  }

  async function salvar(silencioso = false) {
    if (!form.clienteNome) { setErro("Informe o nome do cliente para salvar."); return null; }
    setSalvando(true); setErro(null);
    try {
      const payload = { serviceKey: "rede-mt", cliente: form.clienteNome, status: totalCliente > 0 ? "precificada" : "rascunho", dados: { ...form, cond, custoRows, equipeGta: equipe.serializar(), equipeOrcamento: equipeOrc.serializar() } };
      const res = savedId
        ? await fetch(`/api/propostas/${savedId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await fetch("/api/propostas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao salvar.");
      const id = data.proposta?.id ?? savedId;
      setSavedId(id);
      // O número é reservado pela plataforma ao salvar (contagem única do ano): a tela passa a mostrar o de verdade.
      const numero = Number(data.proposta?.dados?.referenciaSeq);
      if (numero > 0) setForm((f) => ({ ...f, referenciaSeq: numero }));
      edicao.marcarSalvo();
      if (!silencioso) setStatus("Proposta salva.");
      return id;
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao salvar."); return null;
    } finally { setSalvando(false); }
  }

  async function gerar(formato: FormatoDocumento = "docx") {
    setFormato(formato);
    if (!form.clienteNome) { setErro("Informe o nome do cliente."); return; }
    if (!form.cidadeUf) { setErro("Informe a Cidade/UF."); return; }
    if (totalCliente <= 0) { setErro("Informe o custo de projeto e/ou execução."); return; }
    setGerando(true); setErro(null);
    try {
      // Grava antes de gerar, também no rascunho reaberto (aí é o PATCH do
      // registro): o /api/gerar só marca este id como "gerada", e o que mudou
      // depois de reabrir ficaria fora do banco.
      const id = await salvar(true);
      if (!id) return; // salvar já mostrou o erro
      const formData = {
        clienteNome: form.clienteNome, cidadeUf: form.cidadeUf, localAtividade: form.localAtividade,
        referenciaSeq: form.referenciaSeq, dataEmissao: form.dataEmissao, validadeDias: form.validadeDias, formaPagamento: montarFormaPagamento(cond, totalCliente),
        titulo: "PROPOSTA TÉCNICA E COMERCIAL — REDE DE DISTRIBUIÇÃO MT/BT",
        objeto: form.objeto, prazoExecucao: form.prazoExecucao, itens: montarItens(), observacoes: montarObservacoes(),
      };
      const res = await fetch("/api/gerar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serviceKey: "rede-mt", formData, propostaId: id }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error ?? "Falha ao gerar."); }
      await entregarDocumento(res, formato, "rede-mt.docx");
      setStatus(formato === "pdf" ? MENSAGEM_PDF : "Documento gerado e baixado. Registrado no histórico.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao gerar.");
    } finally { setGerando(false); }
  }

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}

      {/* Cliente e local */}
      <section className="section-card">
        <h2 className="section-title">Cliente e local</h2>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-3" label="Nome do cliente *"><ClienteInput value={form.clienteNome} onNome={(v) => set("clienteNome", v)} onCidadeUf={(v) => set("cidadeUf", v)} /></Campo>
          <Campo className="sm:col-span-3" label="Cidade/UF *"><input className="field-input" value={form.cidadeUf} onChange={(e) => set("cidadeUf", e.target.value)} placeholder="Ex.: Goiânia/GO" /></Campo>
          <Campo className="sm:col-span-3" label="Local / obra"><input className="field-input" value={form.localAtividade} onChange={(e) => set("localAtividade", e.target.value)} placeholder="Ex.: Fazenda — zona rural/GO" /></Campo>
          <Campo className="sm:col-span-1" label="Validade (dias)"><input type="number" className="field-input" value={form.validadeDias} onChange={(e) => set("validadeDias", Number(e.target.value))} /></Campo>
          <Campo className="sm:col-span-2" label="Emissão"><input type="date" className="field-input" value={form.dataEmissao} onChange={(e) => set("dataEmissao", e.target.value)} /></Campo>
        </div>
        <p className="mt-2 hint">A referência é gerada automaticamente ao salvar.</p>
      </section>

      {/* Escopo e custo */}
      <section className="section-card">
        <h2 className="section-title">Escopo e custo</h2>
        <p className="mt-1 subtitle">Monte a composição do custo por linha (etapa projeto ou execução). O app soma cada etapa e aplica o <strong>Fator K</strong> para sugerir o preço.</p>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-3" label="Extensão / porte"><input className="field-input" value={form.extensao} onChange={(e) => set("extensao", e.target.value)} placeholder="Ex.: 1 km / loteamento 80 lotes" /></Campo>
          <Campo className="sm:col-span-3" label="Tensão"><input className="field-input" value={form.tensao} onChange={(e) => set("tensao", e.target.value)} placeholder="Ex.: 13,8 kV" /></Campo>
        </div>

        {/* Composição de custo editável */}
        <div className="mt-4 space-y-2">
          <div className="hidden gap-2 px-1 text-xs font-semibold uppercase tracking-wide text-slate-600 sm:flex dark:text-slate-400">
            <span className="w-28">Etapa</span><span className="flex-1">Descrição do custo</span><span className="w-14 text-right">Qtd</span><span className="w-28 text-right">Valor un.</span><span className="w-28 text-right">Total</span><span className="w-6" />
          </div>
          {custoRows.map((r, i) => (
            <div key={i} className="flex flex-col gap-2 sm:flex-row sm:items-center">
              {/* O cabeçalho da grade some abaixo de `sm` e nunca nomeou os
                  campos para leitor de tela: o nome vem por `aria-label`,
                  numerado para distinguir uma linha da outra. */}
              <select className="field-input sm:w-28" aria-label={`Etapa do ${i + 1}º item de custo`} value={r.etapa} onChange={(e) => setRow(i, { etapa: e.target.value as CustoRow["etapa"] })}>
                <option value="projeto">Projeto</option>
                <option value="execucao">Execução</option>
              </select>
              <input className="field-input flex-1" aria-label={`Descrição do ${i + 1}º item de custo`} value={r.descricao} onChange={(e) => setRow(i, { descricao: e.target.value })} placeholder="Descrição do item de custo" />
              <input className="field-input text-right sm:w-14" inputMode="decimal" aria-label={`Quantidade de ${r.descricao || `${i + 1}º item de custo`}`} value={r.qtd} onChange={(e) => setRow(i, { qtd: e.target.value })} placeholder="1" />
              <input className="field-input text-right sm:w-28" inputMode="decimal" aria-label={`Valor unitário de ${r.descricao || `${i + 1}º item de custo`}`} value={r.valorUnit} onChange={(e) => setRow(i, { valorUnit: e.target.value })} placeholder="0,00" />
              <div className="text-right text-sm font-medium text-slate-600 sm:w-28 dark:text-slate-300">{brl(rowTotal(r))}</div>
              <button type="button" className="icon-btn" onClick={() => removeRow(i)} aria-label={`Remover ${r.descricao || `${i + 1}º item de custo`}`}><X className="h-4 w-4" /></button>
            </div>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <button type="button" className="btn-link" onClick={addRow}>+ Adicionar item de custo</button>
          <div className="text-xs text-slate-600 dark:text-slate-400">Custo projeto: <strong className="text-slate-700 dark:text-slate-200">{brl(custoProjeto)}</strong> · Custo execução: <strong className="text-slate-700 dark:text-slate-200">{brl(custoExecucao)}</strong></div>
        </div>

        {preco && (preco.faturamentoProjeto > 0 || preco.faturamentoExecucao > 0) && (
          <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-900/50">
            <Kpi label="Projeto (faturamento)" value={brl(preco.faturamentoProjeto)} />
            <Kpi label="Margem projeto" value={`${nf(preco.margemProjeto * 100, 0)}%`} />
            <Kpi label="Execução (faturamento)" value={brl(preco.faturamentoExecucao)} />
            <Kpi label="Margem execução" value={`${nf(preco.margemExecucao * 100, 0)}%`} />
          </div>
        )}
      </section>

      {/* Preço */}
      <section className="section-card">
        <div className="flex items-center justify-between">
          <h2 className="section-title">Preço</h2>
          {preco && precoTocado.current && preco.faturamentoTotal > 0 && (
            <button type="button" className="btn-link text-xs" onClick={() => { precoTocado.current = false; setForm((f) => ({ ...f, valorProjeto: nf(preco.faturamentoProjeto, 2), valorExecucao: nf(preco.faturamentoExecucao, 2) })); }}>Usar sugerido {brl(preco.faturamentoTotal)}</button>
          )}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-2" label="Valor do projeto (R$)" hint={preco && preco.custoProjeto > 0 ? <p className="mt-1 hint">custo {brl(preco.custoProjeto)} × {nf(preco.fatorKProjeto, 3)} / (1−NF) → {brl(preco.faturamentoProjeto)}</p> : null}>
            <input className="field-input" value={form.valorProjeto} onChange={(e) => { precoTocado.current = true; set("valorProjeto", e.target.value); }} />
          </Campo>
          <Campo className="sm:col-span-2" label="Valor da execução (R$)" hint={preco && preco.custoExecucao > 0 ? <p className="mt-1 hint">custo {brl(preco.custoExecucao)} × Fator K {nf(preco.fatorKExecucao, 2)} → {brl(preco.faturamentoExecucao)}</p> : null}>
            <input className="field-input" value={form.valorExecucao} onChange={(e) => { precoTocado.current = true; set("valorExecucao", e.target.value); }} />
          </Campo>
          <div className="sm:col-span-2 flex items-end">
            <div className="w-full rounded-md bg-gta-navy p-2 text-white shadow-sm">
              <div className="text-xs text-slate-300">Total ao cliente</div>
              <div className="mt-0.5 text-lg font-bold">{brl(totalCliente)}</div>
            </div>
          </div>
        </div>

        {preco && (preco.custoProjeto > 0 || preco.custoExecucao > 0) && (
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Composição do faturamento (uso interno)</p>
            <div className="mt-2 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-900/50">
              <Kpi label="Custo (projeto)" value={brl(preco.custoProjetoSemEquipe)} />
              <Kpi label="Equipe GTA" value={brl(preco.custoEquipe)} />
              <Kpi label="Custo (execução)" value={brl(preco.custoExecucao)} />
              <Kpi label="Faturamento total" value={brl(preco.faturamentoTotal)} destaque />
              <Kpi label="Impostos/NF" value={brl(preco.impostosProjeto + preco.impostosExecucao)} />
              <Kpi label="Lucro líquido" value={brl(preco.lucroProjeto + preco.lucroExecucao)} />
              <Kpi label="Margem projeto" value={`${nf(preco.margemProjeto * 100, 1)}%`} />
              <Kpi label="Margem execução" value={`${nf(preco.margemExecucao * 100, 1)}%`} />
            </div>
            <p className="mt-1 hint">Projeto: faturamento = custo × Fator K / (1 − NF). Execução: custo × Fator K, NF sobre o faturamento. Ajuste em “Parâmetros de preço”.</p>
          </div>
        )}
      </section>

      {/* O detalhamento olha só o PROJETO: é ali que as horas da GTA entram, e
          misturar a execução (obra de terceiro) na mesma margem confundiria as
          duas contas. */}
      <EquipeResponsavelCard estado={equipe} />
      <EquipeResponsavelCard estado={equipeOrc} />

      {/* Só o PROJETO: é ali que as horas da GTA entram. A execução é obra de
          terceiro e tem margem própria, no painel acima. */}
      {preco && (
        <DetalhamentoPreco
          projeto={equipe}
          orcamento={equipeOrc}
          rotuloBase="Faturamento do projeto"
          baseCent={Math.round(preco.faturamentoProjeto * 100)}
          precoSemEquipeCent={Math.round(preco.faturamentoProjetoSemEquipe * 100)}
          custos={[
            { rotulo: "Custo do projeto", valor: preco.custoProjetoSemEquipe },
            { rotulo: "Impostos / NF", valor: preco.impostosProjeto },
          ]}
        />
      )}

      {/* Condições de pagamento */}
      <CondicoesPagamento total={totalCliente} value={cond} onChange={setCond} />

      {/* Textos */}
      <details className="section-card">
        <summary className="cursor-pointer text-sm font-semibold text-gta-navy dark:text-slate-100">Textos da proposta (opcional)</summary>
        <div className="mt-4 space-y-3">
          <Campo label="Objeto"><textarea className="field-input min-h-[70px]" value={form.objeto} onChange={(e) => set("objeto", e.target.value)} /></Campo>
          <Campo label="Condições gerais (uma por linha)"><textarea className="field-input min-h-[90px]" value={form.observacoesExtra} onChange={(e) => set("observacoesExtra", e.target.value)} /></Campo>
          <Campo label="Prazo de execução"><input className="field-input" value={form.prazoExecucao} onChange={(e) => set("prazoExecucao", e.target.value)} /></Campo>
        </div>
      </details>

      {/* Parâmetros */}
      <details className="section-card">
        <summary className="cursor-pointer text-sm font-semibold text-gta-navy dark:text-slate-100">Parâmetros de preço (Fator K e NF de projeto e execução)</summary>
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">Padrão GTA: projeto Fator K 1,889 / NF 15% (margem 40%); execução Fator K 1,7 / NF 6% (margem ~35%).</p>
        <div className="mt-4"><RedeMtParamsForm onSaved={aplicarParams} /></div>
      </details>

      {/* Ações */}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary" onClick={() => salvar(false)} disabled={salvando}>{salvando ? "Salvando…" : savedId ? "Salvar alterações" : "Salvar proposta"}</button>
        <BotoesGerar gerando={gerando ? formato : null} onGerar={gerar} disabled={totalCliente <= 0} />
        <BaixarPlanilhaButton serviceKey="rede-mt" nome={`rede-mt-${form.clienteNome || "proposta"}`} dados={() => ({
          cliente: form.clienteNome,
          // Antes de salvar, o número da tela é só a previsão: a planilha sai sem ele.
          referencia: savedId && form.referenciaSeq ? String(form.referenciaSeq) : undefined,
          custoRows: custoRows.map((r) => ({ etapa: r.etapa, descricao: r.descricao, qtd: parseBR(r.qtd), valorUnit: parseBR(r.valorUnit) })),
          fatorKProjeto: params?.fatorKProjeto ?? preco?.fatorKProjeto ?? 1.889,
          nfProjeto: params?.nfProjeto ?? 0.15,
          fatorKExecucao: params?.fatorKExecucao ?? preco?.fatorKExecucao ?? 1.7,
          nfExecucao: params?.nfExecucao ?? 0.06,
        })} />
        <button className="btn-link" onClick={() => router.push("/propostas")}>Ver propostas</button>
        {status && <span className="text-sm text-green-600 dark:text-green-400">{status}</span>}
      </div>
    </div>
  );
}
