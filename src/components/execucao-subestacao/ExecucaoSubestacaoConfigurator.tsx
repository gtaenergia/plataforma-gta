"use client";

import { ClienteInput } from "@/components/clientes/ClienteInput";
import { BotoesGerar } from "@/components/documento/BotoesGerar";
import { entregarDocumento, MENSAGEM_PDF, type FormatoDocumento } from "@/lib/documento/entregar";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ExecSeParamsForm } from "./ExecSeParamsForm";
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
  potenciaKva: string;
  tipo: "Aérea" | "Abrigada" | "Pedestal";
  custoMateriais: string;
  custoMaoObra: string;
  custoProjetoOutros: string;
  valorServico: string; // faturamento sugerido e editável
  valorEquipamento: string;
  objeto: string;
  prazoExecucao: string;
  observacoesExtra: string;
}

const OBJETO_PADRAO =
  "Execução completa da subestação, contemplando obra civil, montagem eletromecânica, aterramento, ensaios de comissionamento e a documentação técnica pertinente, conforme os padrões da concessionária e as normas técnicas vigentes.";
const OBS_PADRAO = [
  "Equipamentos e materiais principais (transformador, cubículo) faturados diretamente ao cliente.",
  "Serviços conforme normas técnicas vigentes e padrões da concessionária.",
  "Energização sujeita à liberação da concessionária.",
];

const FORM_INICIAL: Form = {
  clienteNome: "", cidadeUf: "", localAtividade: "", referenciaSeq: 1, dataEmissao: HOJE, validadeDias: 20, formaPagamento: "A combinar",
  potenciaKva: "", tipo: "Aérea",
  custoMateriais: "", custoMaoObra: "", custoProjetoOutros: "",
  valorServico: "", valorEquipamento: "0",
  objeto: OBJETO_PADRAO, prazoExecucao: "60 a 90 dias", observacoesExtra: OBS_PADRAO.join("\n"),
};

interface Preco {
  custoMateriais: number; custoMaoObra: number; custoProjetoOutros: number; custo: number;
  custoSemEquipe: number; custoEquipe: number; faturamentoSemEquipe: number;
  fatorK: number; faturamento: number; impostos: number; lucro: number; margem: number;
}

export function ExecucaoSubestacaoConfigurator({ propostaId, criadoPor }: { propostaId?: string; criadoPor?: string }) {
  // Fator K: as horas da GTA entram na base e o preço sobe. Ver `equipeFormaPreco`.
  const equipe = useEquipeResponsavel({ servicoKey: "execucao-subestacao", criadoPor });
  /** O tempo de montar ESTA proposta — existe mesmo se não fechar. */
  const equipeOrc = useEquipeResponsavel({ servicoKey: "execucao-subestacao", criadoPor, escopo: "orcamento" });
  // O engine recebe as duas frentes somadas: para o Fator K é um custo só.
  const custoEquipeTotal = equipe.custoEquipe + equipeOrc.custoEquipe;
  const router = useRouter();
  const [form, setForm] = useState<Form>(FORM_INICIAL);
  const [preco, setPreco] = useState<Preco | null>(null);
  const [recalcNonce, setRecalcNonce] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [formato, setFormato] = useState<FormatoDocumento>("docx");
  const [savedId, setSavedId] = useState<string | undefined>(propostaId);
  const [cond, setCond] = useState<CondPag>(COND_PADRAO);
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

  useEffect(() => {
    if (propostaId) {
      fetch(`/api/propostas/${propostaId}`).then((r) => r.json()).then((d) => {
        if (d.proposta?.dados) {
          const dados = d.proposta.dados as Partial<Form> & { cond?: CondPag; equipeGta?: unknown; equipeOrcamento?: unknown };
          setForm({ ...FORM_INICIAL, ...dados });
          // Só preço salvo trava a sugestão. Ver `precoInformado`.
          precoTocado.current = precoInformado(dados.valorServico);
          if (!precoTocado.current) setRecalcNonce((n) => n + 1);
          if (dados.equipeGta) equipe.restaurar(dados.equipeGta as EquipeSalva); if (dados.equipeOrcamento) equipeOrc.restaurar(dados.equipeOrcamento as EquipeSalva);  if (dados.cond) setCond(dados.cond as CondPag);
        }
      }).catch(() => {});
    } else {
      fetch("/api/propostas/proximo?serviceKey=execucao-subestacao").then((r) => r.json()).then((d) => {
        if (d.seq) setForm((f) => ({ ...f, referenciaSeq: d.seq }));
      }).catch(() => {});
    }
  }, [propostaId]);

  // `custoEquipe` na chave: trocar o responsável precisa refazer o preço.
  const calcKey = JSON.stringify([form.custoMateriais, form.custoMaoObra, form.custoProjetoOutros, custoEquipeTotal, recalcNonce]);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(async () => {
      try {
        const res = await fetch("/api/execucao-subestacao/calcular", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ custoMateriais: parseBR(form.custoMateriais), custoMaoObra: parseBR(form.custoMaoObra), custoProjetoOutros: parseBR(form.custoProjetoOutros), custoEquipe: custoEquipeTotal }),
        });
        if (res.ok) {
          const d = await res.json();
          setPreco(d.preco);
          if (!precoTocado.current && d.preco.custo > 0) setForm((f) => ({ ...f, valorServico: nf(d.preco.faturamento, 2) }));
        }
      } catch { /* ignora */ }
    }, 300);
    return () => { if (debounce.current) clearTimeout(debounce.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calcKey]);

  const valorServico = parseBR(form.valorServico);
  const totalCliente = valorServico + parseBR(form.valorEquipamento);

  function montarItens() {
    const kva = form.potenciaKva.trim();
    const itens: { descricao: string; valor: string; condicao: string }[] = [];
    itens.push({
      descricao:
        `Execução completa da subestação${kva ? ` de ${kva} kVA` : ""} (${form.tipo.toLowerCase()}): obra civil, montagem eletromecânica, ` +
        `cabeamento, aterramento, quadros e proteções, ensaios de comissionamento e ART — equipamentos principais faturados à parte`,
      valor: nf(valorServico, 2),
      condicao: "",
    });
    if (parseBR(form.valorEquipamento) > 0) {
      itens.push({
        descricao: "Fornecimento dos equipamentos principais (transformador, cubículo e acessórios)",
        valor: nf(parseBR(form.valorEquipamento), 2),
        condicao: "faturamento direto do equipamento",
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
      const payload = { serviceKey: "execucao-subestacao", cliente: form.clienteNome, status: totalCliente > 0 ? "precificada" : "rascunho", dados: { ...form, cond, equipeGta: equipe.serializar(), equipeOrcamento: equipeOrc.serializar() } };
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
    if (valorServico <= 0) { setErro("Informe o custo (ou o valor do serviço)."); return; }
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
        titulo: `PROPOSTA TÉCNICA E COMERCIAL — EXECUÇÃO DE SUBESTAÇÃO${form.potenciaKva.trim() ? ` ${form.potenciaKva.trim()} kVA` : ""}`,
        objeto: form.objeto, prazoExecucao: form.prazoExecucao, itens: montarItens(), observacoes: montarObservacoes(),
      };
      const res = await fetch("/api/gerar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serviceKey: "execucao-subestacao", formData, propostaId: id }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error ?? "Falha ao gerar."); }
      await entregarDocumento(res, formato, "execucao-subestacao.docx");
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
          <Campo className="sm:col-span-3" label="Local / obra"><input className="field-input" value={form.localAtividade} onChange={(e) => set("localAtividade", e.target.value)} placeholder="Ex.: Zona rural — GO" /></Campo>
          <Campo className="sm:col-span-1" label="Validade (dias)"><input type="number" className="field-input" value={form.validadeDias} onChange={(e) => set("validadeDias", Number(e.target.value))} /></Campo>
          <Campo className="sm:col-span-2" label="Emissão"><input type="date" className="field-input" value={form.dataEmissao} onChange={(e) => set("dataEmissao", e.target.value)} /></Campo>
        </div>
        <p className="mt-2 hint">A referência é gerada automaticamente ao salvar.</p>
      </section>

      {/* Custo da execução */}
      <section className="section-card">
        <h2 className="section-title">Custo da execução</h2>
        <p className="mt-1 subtitle">Informe o custo do levantamento (BOM). O preço é <strong>custo × Fator K</strong>; o equipamento principal é faturado à parte.</p>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-2" label="Potência (kVA)"><input className="field-input" inputMode="decimal" value={form.potenciaKva} onChange={(e) => set("potenciaKva", e.target.value)} placeholder="Ex.: 750" /></Campo>
          <Campo className="sm:col-span-2" label="Tipo">
            <select className="field-input" value={form.tipo} onChange={(e) => set("tipo", e.target.value as Form["tipo"])}>
              <option value="Aérea">Aérea</option>
              <option value="Abrigada">Abrigada</option>
              <option value="Pedestal">Pedestal</option>
            </select>
          </Campo>
          <Campo className="sm:col-span-2" label="Materiais (R$)"><input className="field-input" inputMode="decimal" value={form.custoMateriais} onChange={(e) => set("custoMateriais", e.target.value)} placeholder="Ex.: 55.000" /></Campo>
          <Campo className="sm:col-span-2" label="Mão de obra (R$)"><input className="field-input" inputMode="decimal" value={form.custoMaoObra} onChange={(e) => set("custoMaoObra", e.target.value)} placeholder="Ex.: 6.000" /></Campo>
          <Campo className="sm:col-span-2" label="Projeto/ART/outros (R$)"><input className="field-input" inputMode="decimal" value={form.custoProjetoOutros} onChange={(e) => set("custoProjetoOutros", e.target.value)} placeholder="Ex.: 12.000" /></Campo>
        </div>

        {/* O resumo de preço que morava aqui repetia, número por número, a
            "Composição do faturamento" da seção Preço — eram dois Fator K na
            mesma tela dizendo a mesma coisa. Ficou só a composição, que é
            completa (equipe, impostos, lucro), como no Carregador. */}
      </section>

      {/* Preço */}
      <section className="section-card">
        <div className="flex items-center justify-between">
          <h2 className="section-title">Preço</h2>
          {preco && precoTocado.current && preco.faturamento > 0 && (
            <button type="button" className="btn-link text-xs" onClick={() => { precoTocado.current = false; setForm((f) => ({ ...f, valorServico: nf(preco.faturamento, 2) })); }}>Usar sugerido {brl(preco.faturamento)}</button>
          )}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-2" label="Valor do serviço (R$) *" hint={preco ? <p className="mt-1 hint">custo {brl(preco.custo)} × Fator K {nf(preco.fatorK, 2)} → sugerido {brl(preco.faturamento)}</p> : null}>
            <input className="field-input" value={form.valorServico} onChange={(e) => { precoTocado.current = true; set("valorServico", e.target.value); }} placeholder="Ex.: 128.790,00" />
          </Campo>
          <Campo className="sm:col-span-2" label="Equipamento (R$, à parte)" hint={<><p className="mt-1 hint">Transformador/cubículo; 0 = por conta do cliente.</p></>}>
            <input className="field-input" value={form.valorEquipamento} onChange={(e) => set("valorEquipamento", e.target.value)} />
          </Campo>
          <div className="sm:col-span-2 flex items-end">
            <div className="w-full rounded-md bg-gta-navy p-2 text-white shadow-sm">
              <div className="text-xs text-slate-300">Total ao cliente</div>
              <div className="mt-0.5 text-lg font-bold">{brl(totalCliente)}</div>
            </div>
          </div>
        </div>

        {preco && preco.custo > 0 && (
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Composição do faturamento (uso interno)</p>
            <div className="mt-2 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-900/50">
              <Kpi label="Custo orçado" value={brl(preco.custoSemEquipe)} />
              <Kpi label="Equipe GTA" value={brl(preco.custoEquipe)} />
              <Kpi label="Custo total" value={brl(preco.custo)} />
              <Kpi label="Fator K (markup)" value={`× ${nf(preco.fatorK, 2)}`} />
              <Kpi label="Faturamento" value={brl(preco.faturamento)} destaque />
              <Kpi label="Impostos/NF" value={brl(preco.impostos)} />
              <Kpi label="Lucro líquido" value={brl(preco.lucro)} />
              <Kpi label="Margem líquida" value={`${nf(preco.margem * 100, 1)}%`} destaque />
            </div>
            <p className="mt-1 hint">Faturamento = custo × Fator K. Margem = (faturamento − custo − impostos) / faturamento. Ajuste em “Parâmetros de preço”.</p>
          </div>
        )}
      </section>

      <EquipeResponsavelCard estado={equipe} />
      <EquipeResponsavelCard estado={equipeOrc} />

      {preco && (
        <DetalhamentoPreco
          projeto={equipe}
          orcamento={equipeOrc}
          baseCent={Math.round(preco.faturamento * 100)}
          precoSemEquipeCent={Math.round(preco.faturamentoSemEquipe * 100)}
          repasses={
            parseBR(form.valorEquipamento) > 0
              ? [{ rotulo: "Trafo e cubículo (equipamento)", valor: parseBR(form.valorEquipamento) }]
              : []
          }
          custos={[
            { rotulo: "Materiais", valor: preco.custoMateriais },
            { rotulo: "Mão de obra", valor: preco.custoMaoObra },
            { rotulo: "Projeto, ART e outros", valor: preco.custoProjetoOutros },
            { rotulo: "Impostos / NF", valor: preco.impostos },
          ]}
        />
      )}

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
        <summary className="cursor-pointer text-sm font-semibold text-gta-navy dark:text-slate-100">Parâmetros de preço (Fator K, impostos)</summary>
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">Faturamento = custo × Fator K. Padrão de execução da GTA: Fator K 1,7 e NF 6% → margem ≈ 35%.</p>
        <div className="mt-4"><ExecSeParamsForm onSaved={aplicarParams} /></div>
      </details>

      {/* Ações */}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary" onClick={() => salvar(false)} disabled={salvando}>{salvando ? "Salvando…" : savedId ? "Salvar alterações" : "Salvar proposta"}</button>
        <BotoesGerar gerando={gerando ? formato : null} onGerar={gerar} disabled={valorServico <= 0} />
        <BaixarPlanilhaButton
          serviceKey="execucao-subestacao"
          nome={`execucao-subestacao-${form.clienteNome || "proposta"}`}
          disabled={valorServico <= 0}
          dados={() => ({
            cliente: form.clienteNome,
            // Antes de salvar, o número da tela é só a previsão: a planilha sai sem ele.
            referencia: savedId && form.referenciaSeq ? String(form.referenciaSeq) : undefined,
            potenciaKva: form.potenciaKva.trim(),
            tipo: form.tipo,
            custoMateriais: parseBR(form.custoMateriais),
            custoMaoObra: parseBR(form.custoMaoObra),
            custoProjetoOutros: parseBR(form.custoProjetoOutros),
            valorServico,
            valorEquipamento: parseBR(form.valorEquipamento),
            fatorK: preco?.fatorK ?? 1.7,
            aliqImpostos: preco && preco.faturamento > 0 ? preco.impostos / preco.faturamento : 0.06,
          })}
        />
        <button className="btn-link" onClick={() => router.push("/propostas")}>Ver propostas</button>
        {status && <span className="text-sm text-green-600 dark:text-green-400">{status}</span>}
      </div>
    </div>
  );
}
