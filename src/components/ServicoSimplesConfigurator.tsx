"use client";

import { ClienteInput } from "@/components/clientes/ClienteInput";
import { BotoesGerar } from "@/components/documento/BotoesGerar";
import { entregarDocumento, MENSAGEM_PDF, type FormatoDocumento } from "@/lib/documento/entregar";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { SERVICOS_SIMPLES } from "./servicos-simples-configs";
import { CondicoesPagamento, montarFormaPagamento, COND_PADRAO, type CondPag } from "@/components/CondicoesPagamento";
import { BaixarPlanilhaButton } from "@/components/BaixarPlanilhaButton";

import { Alert } from "@/components/ui";
import { Campo } from "@/components/Campo";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { DetalhamentoPreco, EquipeResponsavelCard, useEquipeResponsavel, type EquipeSalva } from "@/components/equipe/EquipeResponsavel";
import { precoInformado } from "@/lib/propostas/rascunho";
import { parseBR } from "@/lib/format";
const nf = (v: number, d = 2) =>
  (Number.isFinite(v) ? v : 0).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });
const brl = (v: number) => "R$ " + nf(v, 2);
const HOJE = new Date().toISOString().slice(0, 10);

type Vals = Record<string, string>;

interface Campo {
  name: string;
  label: string;
  /** "number" = contagem inteira; "currency" = valor em R$ (aceita vírgula); "text" livre. */
  type?: "text" | "number" | "currency";
  width?: string; // classe sm:col-span-N
  placeholder?: string;
  help?: string;
  default: string;
}

export interface ServicoSimplesConfig {
  serviceKey: string;
  tituloSecao: string;
  tituloDoc: string;
  objetoPadrao: string;
  obsPadrao: string[];
  prazoPadrao: string;
  formaPadrao?: string;
  campos: Campo[];
  /** Preço sugerido a partir dos valores dos campos. */
  calcularPreco: (v: Vals) => number;
  /** Texto de ajuda sob o valor (opcional). */
  ajudaPreco?: (v: Vals, preco: number) => string;
  /** Descrição do item da proposta. */
  montarDescricao: (v: Vals) => string;
  condicao?: string;
  precoLabel?: string;
}

export function ServicoSimplesConfigurator({ serviceKey, propostaId, criadoPor }: { serviceKey: string; propostaId?: string; criadoPor?: string }) {
  /* Os quatro serviços simples (conexão, analisador, laudo, limpeza) são por
     tabela: o preço não muda com quem executa. Nenhum tem alíquota própria,
     então o cartão usa a padrão da plataforma. */
  const equipe = useEquipeResponsavel({ servicoKey: serviceKey, criadoPor });
  /** O tempo de montar ESTA proposta — existe mesmo se o cliente não fechar. */
  const equipeOrc = useEquipeResponsavel({ servicoKey: "serviceKey", criadoPor, escopo: "orcamento" });
  const router = useRouter();
  const config = SERVICOS_SIMPLES[serviceKey];

  const inicial = (): Vals => ({
    clienteNome: "", cidadeUf: "", localAtividade: "", referenciaSeq: "1", dataEmissao: HOJE, validadeDias: "20",
    formaPagamento: config.formaPadrao ?? "A combinar",
    valorServico: "", objeto: config.objetoPadrao, prazoExecucao: config.prazoPadrao, observacoesExtra: config.obsPadrao.join("\n"),
    ...Object.fromEntries(config.campos.map((c) => [c.name, c.default])),
  });

  const [form, setForm] = useState<Vals>(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [formato, setFormato] = useState<FormatoDocumento>("docx");
  const [savedId, setSavedId] = useState<string | undefined>(propostaId);
  const [cond, setCond] = useState<CondPag>(COND_PADRAO);
  const precoTocado = useRef(false);
  /** Reaplica o sugerido mesmo sem o número mudar (rascunho reaberto sem preço). */
  const [recalcNonce, setRecalcNonce] = useState(0);

  /** Aviso de saída com edição pendente. Ver `useEdicaoPendente`. */
  const edicao = useEdicaoPendente();

  const set = (k: string, v: string) => {
    // `set` é edição de gente; o preenchimento automático usa `setForm` direto.
    edicao.marcarEditado();
    setForm((f) => ({ ...f, [k]: v }));
  };
  const driver = (): Vals => Object.fromEntries(config.campos.map((c) => [c.name, String(form[c.name] ?? "")]));

  useEffect(() => {
    if (propostaId) {
      fetch(`/api/propostas/${propostaId}`).then((r) => r.json()).then((d) => {
        if (d.proposta?.dados) {
          const dados = d.proposta.dados as Record<string, unknown>;
          setForm((f) => ({ ...f, ...(dados as Vals) }));
          if (dados.cond && typeof dados.cond === "object") setCond(dados.cond as CondPag);
          if (dados.equipeGta) equipe.restaurar(dados.equipeGta as EquipeSalva);
          if (dados.equipeOrcamento) equipeOrc.restaurar(dados.equipeOrcamento as EquipeSalva);
          // Só preço salvo trava a sugestão. Ver `precoInformado`.
          precoTocado.current = precoInformado(dados.valorServico);
          if (!precoTocado.current) setRecalcNonce((n) => n + 1);
        }
      }).catch(() => {});
    } else {
      fetch(`/api/propostas/proximo?serviceKey=${config.serviceKey}`).then((r) => r.json()).then((d) => {
        if (d.seq) setForm((f) => ({ ...f, referenciaSeq: String(d.seq) }));
      }).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propostaId]);

  const precoSugerido = config.calcularPreco(driver());
  useEffect(() => {
    if (!precoTocado.current && precoSugerido > 0) setForm((f) => ({ ...f, valorServico: nf(precoSugerido, 2) }));
  }, [precoSugerido, recalcNonce]);

  const valorServico = parseBR(form.valorServico);

  function montarItens() {
    return [{ descricao: config.montarDescricao(driver()), valor: nf(valorServico, 2), condicao: "" }];
  }
  function montarObservacoes() {
    return (form.observacoesExtra ?? "").split("\n").filter((l) => l.trim());
  }

  async function salvar(silencioso = false) {
    if (!form.clienteNome) { setErro("Informe o nome do cliente para salvar."); return null; }
    setSalvando(true); setErro(null);
    try {
      const payload = { serviceKey: config.serviceKey, cliente: form.clienteNome, status: valorServico > 0 ? "precificada" : "rascunho", dados: { ...form, cond, equipeGta: equipe.serializar(), equipeOrcamento: equipeOrc.serializar() } };
      const res = savedId
        ? await fetch(`/api/propostas/${savedId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
        : await fetch("/api/propostas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Falha ao salvar.");
      const id = data.proposta?.id ?? savedId;
      setSavedId(id);
      // O número é reservado pela plataforma ao salvar (contagem única do ano): a tela passa a mostrar o de verdade.
      const numero = Number(data.proposta?.dados?.referenciaSeq);
      if (numero > 0) setForm((f) => ({ ...f, referenciaSeq: String(numero) }));
      edicao.marcarSalvo();
      if (!silencioso) setStatusMsg("Proposta salva.");
      return id;
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao salvar."); return null;
    } finally { setSalvando(false); }
  }

  async function gerar(formato: FormatoDocumento = "docx") {
    setFormato(formato);
    if (!form.clienteNome) { setErro("Informe o nome do cliente."); return; }
    if (!form.cidadeUf) { setErro("Informe a Cidade/UF."); return; }
    if (valorServico <= 0) { setErro("Informe o valor do serviço."); return; }
    setGerando(true); setErro(null);
    try {
      // Grava antes de gerar, também no rascunho reaberto (aí é o PATCH do
      // registro): o /api/gerar só marca este id como "gerada", e o que mudou
      // depois de reabrir ficaria fora do banco.
      const id = await salvar(true);
      if (!id) return; // salvar já mostrou o erro
      const formData = {
        clienteNome: form.clienteNome, cidadeUf: form.cidadeUf, localAtividade: form.localAtividade,
        referenciaSeq: form.referenciaSeq, dataEmissao: form.dataEmissao, validadeDias: form.validadeDias, formaPagamento: montarFormaPagamento(cond, valorServico),
        titulo: config.tituloDoc, objeto: form.objeto, prazoExecucao: form.prazoExecucao, itens: montarItens(), observacoes: montarObservacoes(),
      };
      const res = await fetch("/api/gerar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serviceKey: config.serviceKey, formData, propostaId: id }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error ?? "Falha ao gerar."); }
      await entregarDocumento(res, formato, `${config.serviceKey}.docx`);
      setStatusMsg(formato === "pdf" ? MENSAGEM_PDF : "Documento gerado e baixado. Registrado no histórico.");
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
          <Campo className="sm:col-span-3" label="Local / obra"><input className="field-input" value={form.localAtividade} onChange={(e) => set("localAtividade", e.target.value)} /></Campo>
          <Campo className="sm:col-span-1" label="Validade (dias)"><input type="number" className="field-input" value={form.validadeDias} onChange={(e) => set("validadeDias", e.target.value)} /></Campo>
          <Campo className="sm:col-span-2" label="Emissão"><input type="date" className="field-input" value={form.dataEmissao} onChange={(e) => set("dataEmissao", e.target.value)} /></Campo>
        </div>
        <p className="mt-2 hint">A referência é gerada automaticamente ao salvar.</p>
      </section>

      {/* Campos do serviço */}
      <section className="section-card">
        <h2 className="section-title">{config.tituloSecao}</h2>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          {config.campos.map((c) => (
            <Campo key={c.name} className={c.width ?? "sm:col-span-2"} label={<>{c.label}</>} hint={c.help && <p className="mt-1 hint">{c.help}</p>}>
              <input className="field-input" type={c.type === "number" ? "number" : "text"} inputMode={c.type === "number" || c.type === "currency" ? "decimal" : undefined} value={form[c.name] ?? ""} onChange={(e) => set(c.name, e.target.value)} placeholder={c.placeholder} />
            </Campo>
          ))}
        </div>
      </section>

      {/* Preço */}
      <section className="section-card">
        <div className="flex items-center justify-between">
          <h2 className="section-title">Preço</h2>
          {precoSugerido > 0 && precoTocado.current && (
            <button type="button" className="btn-link text-xs" onClick={() => { precoTocado.current = false; setForm((f) => ({ ...f, valorServico: nf(precoSugerido, 2) })); }}>Usar sugerido {brl(precoSugerido)}</button>
          )}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-3" label={<>{config.precoLabel ?? "Valor do serviço (R$)"} *</>} hint={precoSugerido > 0 && config.ajudaPreco ? <p className="mt-1 hint">{config.ajudaPreco(driver(), precoSugerido)}</p> : null}>
            <input className="field-input" value={form.valorServico} onChange={(e) => { precoTocado.current = true; set("valorServico", e.target.value); }} />
          </Campo>
          <div className="sm:col-span-3 flex items-end">
            <div className="w-full rounded-md bg-gta-navy p-2 text-white shadow-sm">
              <div className="text-xs text-slate-300">Total ao cliente</div>
              <div className="mt-0.5 text-lg font-bold">{brl(valorServico)}</div>
            </div>
          </div>
        </div>
      </section>

      <EquipeResponsavelCard estado={equipe} />
      <EquipeResponsavelCard estado={equipeOrc} />

      {/* Sem alíquota própria: usa a padrão da plataforma, que o hook traz. */}
      <DetalhamentoPreco
        projeto={equipe}
        orcamento={equipeOrc}
        baseCent={Math.round(valorServico * 100)}
        precoSemEquipeCent={Math.round(valorServico * 100)}
        custos={[{ rotulo: "Impostos", valor: valorServico * equipe.impostoPadrao }]}
      />

      <CondicoesPagamento total={valorServico} value={cond} onChange={setCond} />

      {/* Textos */}
      <details className="section-card">
        <summary className="cursor-pointer text-sm font-semibold text-gta-navy dark:text-slate-100">Textos da proposta (opcional)</summary>
        <div className="mt-4 space-y-3">
          <Campo label="Objeto"><textarea className="field-input min-h-[70px]" value={form.objeto} onChange={(e) => set("objeto", e.target.value)} /></Campo>
          <Campo label="Condições gerais (uma por linha)"><textarea className="field-input min-h-[90px]" value={form.observacoesExtra} onChange={(e) => set("observacoesExtra", e.target.value)} /></Campo>
          <Campo label="Prazo de execução"><input className="field-input" value={form.prazoExecucao} onChange={(e) => set("prazoExecucao", e.target.value)} /></Campo>
          <p className="hint">A forma de pagamento é montada na seção “Condições de pagamento” acima.</p>
        </div>
      </details>

      {/* Ações */}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary" onClick={() => salvar(false)} disabled={salvando}>{salvando ? "Salvando…" : savedId ? "Salvar alterações" : "Salvar proposta"}</button>
        <BotoesGerar gerando={gerando ? formato : null} onGerar={gerar} disabled={valorServico <= 0} />
        <BaixarPlanilhaButton serviceKey={config.serviceKey} disabled={valorServico <= 0} nome={`${config.serviceKey}-${form.clienteNome || "proposta"}`} dados={() => ({
          cliente: form.clienteNome, servico: config.tituloSecao,
          itens: [{ descricao: config.montarDescricao(driver()), valor: valorServico }],
          total: valorServico,
        })} />
        <button className="btn-link" onClick={() => router.push("/propostas")}>Ver propostas</button>
        {statusMsg && <span className="text-sm text-green-600 dark:text-green-400">{statusMsg}</span>}
      </div>
    </div>
  );
}
