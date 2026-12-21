"use client";

import { ClienteInput } from "@/components/clientes/ClienteInput";
import { BotoesGerar } from "@/components/documento/BotoesGerar";
import { entregarDocumento, MENSAGEM_PDF, type FormatoDocumento } from "@/lib/documento/entregar";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, X } from "lucide-react";
import { CarregadorParamsForm } from "./CarregadorParamsForm";
import { CopyButton } from "@/components/CopyButton";
import { CondicoesPagamento, montarFormaPagamento, COND_PADRAO, type CondPag } from "@/components/CondicoesPagamento";
import { BaixarPlanilhaButton } from "@/components/BaixarPlanilhaButton";
import { Alert, Kpi } from "@/components/ui";
import { POTENCIAS_CA, acharPotencia } from "@/services/carregador/potencias";
import { precoEV } from "@/services/carregador/engine";
import { Campo } from "@/components/Campo";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { DetalhamentoPreco, EquipeResponsavelCard, useEquipeResponsavel, type EquipeSalva } from "@/components/equipe/EquipeResponsavel";
import { precoInformado } from "@/lib/propostas/rascunho";
import { buildReference, parseBR } from "@/lib/format";
import { svgUnifilarEV } from "@/services/carregador/diagrama";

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
  potenciaKw: string;
  fase: "mono" | "tri";
  distanciaM: string;
  qtdPontos: number;
  protecaoCcIntegrada: boolean;
  valorServico: string;
  valorEquipamento: string;
  subtitulo: string;
  objeto: string;
  textoObjetivo: string;
  prazoExecucao: string;
}

const SUBTITULO_PADRAO = "INFRAESTRUTURA PARA CARREGAMENTO DE VEÍCULO ELÉTRICO  ·  NBR 5410 / NBR 17019";
const OBJETO_PADRAO =
  "Implantação de ponto(s) de carregamento para veículos elétricos, contemplando projeto, infraestrutura elétrica, proteções, aterramento, instalação, parametrização e ART, conforme a ABNT NBR 5410.";
const OBJETIVO_PADRAO =
  "A presente proposta tem como objetivo a implantação da infraestrutura elétrica para carregamento de veículo(s) elétrico(s), contemplando o dimensionamento conforme a ABNT NBR 5410 e a NBR 17019, o fornecimento e a instalação dos materiais, as proteções elétricas, o aterramento dedicado e a parametrização do(s) ponto(s) de recarga, com segurança e em conformidade com as normas técnicas vigentes.";

const FORM_INICIAL: Form = {
  clienteNome: "", cidadeUf: "", localAtividade: "", referenciaSeq: 1, dataEmissao: HOJE, validadeDias: 20, formaPagamento: "A combinar",
  potenciaKw: "7.4", fase: "mono", distanciaM: "20", qtdPontos: 1, protecaoCcIntegrada: true,
  valorServico: "", valorEquipamento: "0",
  subtitulo: SUBTITULO_PADRAO, objeto: OBJETO_PADRAO, textoObjetivo: OBJETIVO_PADRAO, prazoExecucao: "15 a 30 dias",
};

interface Sizing {
  tensao: number; correnteNominal: number; correnteProjeto: number; disjuntorA: number;
  polos: number; secaoMm2: number; quedaPct: number; nCondutores: number; nDps: number; eletroduto: string; drTipo: "A" | "B";
  acimaDoCatalogo: boolean; quedaAcimaDoLimite: boolean;
}
interface AvisoTec { nivel: "atencao" | "critico"; titulo: string; detalhe: string }
interface BomItem { categoria: string; descricao: string; unidade: string; qtd: number; precoUnit: number; precoTotal: number }
interface Bom { itens: BomItem[]; custoMateriais: number }
/** Linha editável da lista de materiais (qtd/preço como texto p/ edição). */
interface MatRow { categoria: string; descricao: string; unidade: string; qtd: string; precoUnit: string }
interface Params { maoObraPorPonto: number; fatorK: number; aliqImpostos: number }

const seedRow = (it: BomItem): MatRow => ({
  categoria: it.categoria, descricao: it.descricao, unidade: it.unidade,
  qtd: String(it.qtd), precoUnit: nf(it.precoUnit, 2),
});
const rowTotal = (m: MatRow) => parseBR(m.qtd) * parseBR(m.precoUnit);
const serializarBom = (itens: MatRow[]) => itens.map((m) => `${m.qtd}|${m.descricao}|${m.precoUnit}`).join("\n");

export function CarregadorConfigurator({ propostaId, criadoPor }: { propostaId?: string; criadoPor?: string }) {
  const router = useRouter();
  /*
   * Fator K: as horas da GTA entram na base de custo, então escolher o
   * responsável MUDA o preço. O hook guarda quem executa; o cálculo logo
   * abaixo soma o custo antes do markup. Ver `equipeFormaPreco`.
   */
  const equipe = useEquipeResponsavel({ servicoKey: "carregador", criadoPor });
  /** O tempo de montar ESTA proposta — custo que existe mesmo se não fechar. */
  const equipeOrc = useEquipeResponsavel({ servicoKey: "carregador", criadoPor, escopo: "orcamento" });
  // O engine recebe as duas frentes somadas: para o Fator K é um custo só.
  const custoEquipeTotal = equipe.custoEquipe + equipeOrc.custoEquipe;
  const [form, setForm] = useState<Form>(FORM_INICIAL);
  const [sizing, setSizing] = useState<Sizing | null>(null);
  const [bom, setBom] = useState<Bom | null>(null);
  const [materiais, setMateriais] = useState<MatRow[]>([]);
  const [params, setParams] = useState<Params | null>(null);
  const [recalcNonce, setRecalcNonce] = useState(0);
  const [avisos, setAvisos] = useState<AvisoTec[]>([]);
  /** true quando a potência foi digitada à mão (fora do catálogo). */
  const [potenciaCustom, setPotenciaCustom] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [formato, setFormato] = useState<FormatoDocumento>("docx");
  const [savedId, setSavedId] = useState<string | undefined>(propostaId);
  const [cond, setCond] = useState<CondPag>(COND_PADRAO);
  const precoTocado = useRef(false);
  /**
   * A lista segue a sugestão do cálculo ATÉ o usuário mexer nela; a partir daí
   * é dele e nenhum recálculo sobrescreve o que foi digitado. Vale ainda mais
   * aqui, onde o PREÇO sai da lista editada.
   */
  const matTocado = useRef(false);
  /** Sugestão vigente quando a edição começou — base para avisar que o
   *  dimensionamento mudou depois disso. */
  const bomNaEdicao = useRef("");

  /** Aviso de saída com edição pendente. Ver `useEdicaoPendente`. */
  const edicao = useEdicaoPendente();

  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    // `set` é edição de gente; o preenchimento automático usa `setForm` direto
    // e não marca — senão a tela nasceria "suja" só de carregar.
    edicao.marcarEditado();
    setForm((f) => ({ ...f, [k]: v }));
  };

  // Casa a potência atual com o catálogo. Mudar a alimentação à mão pode tirar
  // a combinação da lista — aí o seletor cai em "Outra potência…" sozinho.
  const potenciaAtual = acharPotencia(parseBR(form.potenciaKw), form.fase);
  const potenciaSelecionada = potenciaCustom || !potenciaAtual ? "outra" : `${potenciaAtual.kw}|${potenciaAtual.fase}`;
  const aplicarParams = () => { precoTocado.current = false; setRecalcNonce((n) => n + 1); };

  useEffect(() => {
    if (propostaId) {
      fetch(`/api/propostas/${propostaId}`).then((r) => r.json()).then((d) => {
        const dados = d.proposta?.dados as (Partial<Form> & { materiais?: MatRow[]; cond?: CondPag; equipeGta?: EquipeSalva; equipeOrcamento?: EquipeSalva }) | undefined;
        if (dados) {
          setForm({ ...FORM_INICIAL, ...dados });
          // Só preço salvo trava a sugestão. Ver `precoInformado`.
          precoTocado.current = precoInformado(dados.valorServico);
          if (!precoTocado.current) setRecalcNonce((n) => n + 1);
          if (dados.cond) setCond(dados.cond as CondPag);
          // Sem repor a equipe, reabrir zeraria o custo e o preço SUGERIDO
          // cairia para o valor sem ninguém apontado.
          if (dados.equipeGta) equipe.restaurar(dados.equipeGta);
          if (dados.equipeOrcamento) equipeOrc.restaurar(dados.equipeOrcamento);
          // Lista salva é escolha do usuário: entra já "tocada".
          if (Array.isArray(dados.materiais) && dados.materiais.length) { setMateriais(dados.materiais); matTocado.current = true; }
        }
      }).catch(() => {});
    } else {
      fetch("/api/propostas/proximo?serviceKey=carregador").then((r) => r.json()).then((d) => {
        if (d.seq) setForm((f) => ({ ...f, referenciaSeq: d.seq }));
      }).catch(() => {});
    }
  }, [propostaId]);

  const calcKey = JSON.stringify([form.potenciaKw, form.fase, form.distanciaM, form.qtdPontos, form.protecaoCcIntegrada, recalcNonce]);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (parseBR(form.potenciaKw) <= 0) { setSizing(null); setBom(null); return; }
    if (debounce.current) clearTimeout(debounce.current);
    debounce.current = setTimeout(async () => {
      try {
        const res = await fetch("/api/carregador/calcular", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ potenciaKw: parseBR(form.potenciaKw), fase: form.fase, distanciaM: parseBR(form.distanciaM), qtdPontos: form.qtdPontos, protecaoCcIntegrada: form.protecaoCcIntegrada }),
        });
        if (res.ok) {
          const d = await res.json();
          setSizing(d.sizing); setAvisos(d.avisos ?? []); setBom(d.bom); setParams(d.params);
          // Re-semeia a lista SÓ enquanto o usuário não mexeu nela; depois
          // disso sobrescrever apagaria o que ele digitou.
          if (!matTocado.current) setMateriais(d.bom.itens.map(seedRow));
          else if (!bomNaEdicao.current) bomNaEdicao.current = serializarBom(d.bom.itens.map(seedRow));
        }
      } catch { /* ignora */ }
    }, 300);
    return () => { if (debounce.current) clearTimeout(debounce.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calcKey]);

  /*
   * Preço recalculado a partir da lista EDITADA de materiais.
   *
   * Chama o MESMO `precoEV` da rota. Aqui havia uma cópia da fórmula escrita à
   * mão, com o comentário "mesma fórmula do engine" — e ela deixou de ser a
   * mesma no instante em que uma das duas ganhou o custo de equipe: a tela
   * cobrava as horas, a rota devolvia preço sem elas. O engine é puro (não
   * importa nada), então roda no cliente sem cerimônia.
   */
  const custoMateriais = materiais.reduce((s, m) => s + rowTotal(m), 0);
  const preco = params ? precoEV(custoMateriais, form.qtdPontos, params, custoEquipeTotal) : null;

  // sugere o valor do serviço quando o usuário ainda não editou o preço.
  // `recalcNonce` reaplica mesmo sem o número mudar: o rascunho reaberto sem
  // preço apaga o sugerido que já estava na tela.
  const sugerido = preco?.preco ?? 0;
  useEffect(() => {
    if (!precoTocado.current && sugerido > 0) setForm((f) => ({ ...f, valorServico: nf(sugerido, 2) }));
  }, [sugerido, recalcNonce]);

  const totalCliente = parseBR(form.valorServico) + parseBR(form.valorEquipamento);

  // edição da lista de materiais
  /** Primeira edição: a lista passa a ser do usuário e guarda a sugestão da hora. */
  const marcarTocado = () => {
    if (matTocado.current) return;
    matTocado.current = true;
    bomNaEdicao.current = serializarBom(bom ? bom.itens.map(seedRow) : []);
  };
  const setMat = (i: number, k: keyof MatRow, v: string) => { marcarTocado(); setMateriais((ms) => ms.map((m, j) => (j === i ? { ...m, [k]: v } : m))); };
  const addMat = () => { marcarTocado(); setMateriais((ms) => [...ms, { categoria: "Diversos", descricao: "", unidade: "un", qtd: "1", precoUnit: "0" }]); };
  const removeMat = (i: number) => { marcarTocado(); setMateriais((ms) => ms.filter((_, j) => j !== i)); };
  const restaurarSugestao = () => {
    if (!bom) return;
    matTocado.current = false;
    bomNaEdicao.current = "";
    setMateriais(bom.itens.map(seedRow));
  };
  /** O dimensionamento mudou depois que a edição começou? */
  const listaDesatualizada = useMemo(() => {
    if (!matTocado.current || !bom?.itens?.length || !bomNaEdicao.current) return false;
    return serializarBom(bom.itens.map(seedRow)) !== bomNaEdicao.current;
    // `materiais` entra de propósito: as refs mudam junto com ela, e sem isso
    // o aviso ficaria preso no valor antigo após "Restaurar sugestão".
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bom, materiais]);

  function montarMateriais() {
    return materiais
      .filter((m) => m.descricao.trim())
      .map((m) => ({ qtde: `${m.qtd} ${m.unidade}`.trim(), descricao: m.descricao }));
  }

  async function salvar(silencioso = false) {
    if (!form.clienteNome) { setErro("Informe o nome do cliente para salvar."); return null; }
    setSalvando(true); setErro(null);
    try {
      const payload = { serviceKey: "carregador", cliente: form.clienteNome, status: totalCliente > 0 ? "precificada" : "rascunho", dados: { ...form, materiais, cond, equipeGta: equipe.serializar(), equipeOrcamento: equipeOrc.serializar() } };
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
    if (!sizing) { setErro("Informe a potência do carregador para dimensionar."); return; }
    if (!form.clienteNome) { setErro("Informe o nome do cliente."); return; }
    if (!form.cidadeUf) { setErro("Informe a Cidade/UF."); return; }
    if (parseBR(form.valorServico) <= 0) { setErro("Informe o valor do serviço."); return; }
    setGerando(true); setErro(null);
    try {
      // Grava antes de gerar, também no rascunho reaberto (aí é o PATCH do
      // registro): o /api/gerar só marca este id como "gerada", e o que mudou
      // depois de reabrir ficaria fora do banco.
      const id = await salvar(true);
      if (!id) return; // salvar já mostrou o erro
      const formData = {
        clienteNome: form.clienteNome, cidadeUf: form.cidadeUf,
        referenciaSeq: form.referenciaSeq, dataEmissao: form.dataEmissao, validadeDias: form.validadeDias, formaPagamento: montarFormaPagamento(cond, totalCliente),
        subtitulo: form.subtitulo, objeto: form.objeto, textoObjetivo: form.textoObjetivo,
        potenciaKw: form.potenciaKw, sizing, materiais: montarMateriais(),
        valorServico: form.valorServico, valorEquipamento: form.valorEquipamento,
        prazoExecucao: form.prazoExecucao,
      };
      const res = await fetch("/api/gerar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ serviceKey: "carregador", formData, propostaId: id }) });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error ?? "Falha ao gerar."); }
      await entregarDocumento(res, formato, "carregador.docx");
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
          <Campo className="sm:col-span-3" label="Local da instalação"><input className="field-input" value={form.localAtividade} onChange={(e) => set("localAtividade", e.target.value)} placeholder="Ex.: Garagem — vaga 12" /></Campo>
          <Campo className="sm:col-span-1" label="Validade (dias)"><input type="number" className="field-input" value={form.validadeDias} onChange={(e) => set("validadeDias", Number(e.target.value))} /></Campo>
          <Campo className="sm:col-span-2" label="Emissão"><input type="date" className="field-input" value={form.dataEmissao} onChange={(e) => set("dataEmissao", e.target.value)} /></Campo>
        </div>
        <p className="mt-2 hint">A referência é gerada automaticamente ao salvar.</p>
      </section>

      {/* Dados do carregador */}
      <section className="section-card">
        <h2 className="section-title">Carregador e infraestrutura</h2>
        <p className="mt-1 subtitle">O sistema dimensiona a proteção e o cabo (NBR 5410) e sugere a lista de materiais.</p>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <div className="sm:col-span-4">
            <label className="field-label" htmlFor="ev-potencia">Potência de recarga *</label>
            <select
              id="ev-potencia"
              className="field-input"
              value={potenciaSelecionada}
              onChange={(e) => {
                if (e.target.value === "outra") { setPotenciaCustom(true); return; }
                const [kw, fase] = e.target.value.split("|");
                setPotenciaCustom(false);
                setForm((f) => ({ ...f, potenciaKw: kw, fase: fase as Form["fase"] }));
              }}
            >
              {POTENCIAS_CA.map((p) => (
                <option key={`${p.kw}|${p.fase}`} value={`${p.kw}|${p.fase}`}>{p.rotulo}</option>
              ))}
              <option value="outra">Outra potência…</option>
            </select>
          </div>
          {potenciaCustom && (
            <div className="sm:col-span-2">
              <label className="field-label" htmlFor="ev-potencia-livre">Potência (kW) *</label>
              <input id="ev-potencia-livre" className="field-input" inputMode="decimal" value={form.potenciaKw} onChange={(e) => set("potenciaKw", e.target.value)} placeholder="Ex.: 9,6" />
            </div>
          )}
          <Campo className="sm:col-span-2" label="Alimentação">
            <select className="field-input" value={form.fase} onChange={(e) => set("fase", e.target.value as Form["fase"])}>
              <option value="mono">Monofásico (220 V)</option>
              <option value="tri">Trifásico (380 V)</option>
            </select>
          </Campo>
          <Campo className="sm:col-span-1" label="Distância (m)"><input className="field-input" inputMode="decimal" value={form.distanciaM} onChange={(e) => set("distanciaM", e.target.value)} /></Campo>
          <Campo className="sm:col-span-1" label="Nº de pontos"><input type="number" className="field-input" value={form.qtdPontos} onChange={(e) => set("qtdPontos", Number(e.target.value))} /></Campo>
        </div>

        {/* A quem a potência escolhida serve. Em CA quem limita é o carregador
            de bordo do carro — vender 22 kW para um carro de 7 kW é gastar
            infraestrutura à toa, e é o erro mais comum da categoria. */}
        {potenciaAtual && (
          <div className="mt-3 subcard">
            <p className="text-sm font-semibold text-gta-navy dark:text-slate-100">
              {potenciaAtual.rotulo} · recupera cerca de {potenciaAtual.kmPorHora} km por hora
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{potenciaAtual.atende}</p>
            <p className="hint mt-2">
              Em corrente alternada quem limita a potência é o carregador de bordo do veículo, não o ponto de
              recarga: um carro de 7 kW ligado a um ponto de 22 kW continua puxando 7 kW.
            </p>
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-6" label="Proteção diferencial (NBR 17019)" hint={<><p className="mt-1 hint">A NBR 17019 proíbe DR Tipo AC. A maioria dos WallBox (WEG, Intelbras, Wallbox) tem detecção de 6 mA CC integrada.</p></>}>
            <select className="field-input" value={form.protecaoCcIntegrada ? "sim" : "nao"} onChange={(e) => set("protecaoCcIntegrada", e.target.value === "sim")}>
              <option value="sim">Carregador com detecção de 6 mA CC integrada → DR Tipo A</option>
              <option value="nao">Sem detecção integrada → DR Tipo B (obrigatório)</option>
            </select>
          </Campo>
        </div>

        {sizing && (
          <div className="mt-4 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-900/50">
            <Kpi label="Disjuntor" value={`${sizing.disjuntorA} A · ${sizing.polos}P`} destaque />
            <Kpi label="Corrente nominal" value={`${nf(sizing.correnteNominal, 1)} A`} />
            <Kpi label="Corrente de projeto" value={`${nf(sizing.correnteProjeto, 1)} A`} />
            <Kpi label="Condutor" value={`${sizing.nCondutores} × ${sizing.secaoMm2} mm²`} />
            <Kpi label="Eletroduto" value={sizing.eletroduto} />
            <Kpi label="Queda de tensão" value={`${nf(sizing.quedaPct * 100, 2)}%`} />
            <Kpi label="DR (NBR 17019)" value={`Tipo ${sizing.drTipo} · ${sizing.disjuntorA} A`} />
            <Kpi label="DPS" value={`${sizing.nDps} × Classe II`} />
          </div>
        )}

        {/* Travas técnicas: o que reprovaria na obra ou sairia errado na proposta. */}
        {avisos.length > 0 && (
          <div className="mt-3 space-y-2">
            {avisos.map((a) => (
              <Alert key={a.titulo} tone={a.nivel === "critico" ? "red" : "amber"} titulo={a.titulo}>
                {a.detalhe}
              </Alert>
            ))}
          </div>
        )}
        {!sizing && (
          <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-500 dark:bg-slate-900/50 dark:text-slate-400">Informe a <strong>potência</strong> para dimensionar.</p>
        )}
      </section>

      {/* Lista de materiais editável */}
      {materiais.length > 0 && (
        <section className="section-card">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="section-title">Lista de materiais (custo interno)</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary !py-1.5 text-xs" onClick={restaurarSugestao}>Restaurar sugestão</button>
              <CopyButton label="Copiar lista" text={() => materiais.map((m) => `${m.qtd}\t${m.unidade}\t${m.descricao}`).join("\n")} />
            </div>
          </div>
          <p className="mt-1 subtitle">
            Sugestão a partir dos orçamentos da GTA — <strong>edite quantidades e preços</strong> (mudam com frequência). Custo total: <strong>{brl(custoMateriais)}</strong>.
          </p>
          {/* Editada, a lista para de acompanhar o cálculo (senão apagaria o que
              foi digitado). Aqui o PREÇO sai dela, então avisar é essencial. */}
          {listaDesatualizada && (
            <Alert tone="amber" className="mt-2">
              O dimensionamento mudou depois que você editou esta lista — ela não acompanha mais o cálculo, e o custo
              acima vem dela. Confira os itens ou{" "}
              <button type="button" className="toque font-semibold underline" onClick={restaurarSugestao}>
                restaure a sugestão
              </button>
              {" "}(isso descarta suas edições).
            </Alert>
          )}
          <div className="mt-3 overflow-x-auto">
            <table className="table-compacta min-w-[560px]">
              <thead>
                <tr>
                  <th className="py-1 pr-2 font-medium">Material</th>
                  <th className="w-16 px-1 font-medium">Qtd</th>
                  <th className="w-14 px-1 font-medium">Un.</th>
                  <th className="w-24 px-1 text-right font-medium">Unit. (R$)</th>
                  <th className="w-24 px-1 text-right font-medium">Total</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {materiais.map((m, i) => (
                  <tr key={i}>
                    {/* O cabeçalho da coluna não nomeia o campo para um leitor de
                        tela; sem `aria-label` a lista vira dezenas de caixas
                        anônimas. O nome do material entra no rótulo para
                        distinguir a linha. */}
                    <td className="py-1 pr-2"><input className="field-input !px-2 !py-1 text-sm" value={m.descricao} onChange={(e) => setMat(i, "descricao", e.target.value)} placeholder="Descrição" aria-label={`Material da linha ${i + 1}`} /></td>
                    <td className="px-1"><input className="field-input !px-2 !py-1 text-sm" inputMode="decimal" value={m.qtd} onChange={(e) => setMat(i, "qtd", e.target.value)} aria-label={`Quantidade de ${m.descricao || `material da linha ${i + 1}`}`} /></td>
                    <td className="px-1"><input className="field-input !px-1.5 !py-1 text-sm" value={m.unidade} onChange={(e) => setMat(i, "unidade", e.target.value)} aria-label={`Unidade de ${m.descricao || `material da linha ${i + 1}`}`} /></td>
                    <td className="px-1"><input className="field-input !px-2 !py-1 text-right text-sm" inputMode="decimal" value={m.precoUnit} onChange={(e) => setMat(i, "precoUnit", e.target.value)} aria-label={`Preço unitário de ${m.descricao || `material da linha ${i + 1}`}`} /></td>
                    <td className="whitespace-nowrap px-1 text-right text-slate-600 dark:text-slate-300">{brl(rowTotal(m))}</td>
                    <td className="px-0 text-center">
                      <button type="button" onClick={() => removeMat(i)} className="icon-btn" aria-label={`Remover ${m.descricao || `material da linha ${i + 1}`}`}>
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button type="button" className="btn-secondary mt-3 !py-1.5 text-xs" onClick={addMat}>+ Adicionar material</button>
        </section>
      )}

      {/* Preço */}
      <section className="section-card">
        <div className="flex items-center justify-between">
          <h2 className="section-title">Preço</h2>
          {preco && precoTocado.current && (
            <button type="button" className="toque -my-1 px-1 py-2 text-xs btn-link" onClick={() => { precoTocado.current = false; setForm((f) => ({ ...f, valorServico: nf(preco.preco, 2) })); }}>Usar sugerido {brl(preco.preco)}</button>
          )}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
          <Campo className="sm:col-span-2" label="Valor do serviço (R$) *" hint={preco ? <p className="mt-1 hint">custo {brl(preco.custoGeral)} × Fator K {nf(preco.fatorK, 2)} → sugerido {brl(preco.preco)} · margem líq. {nf(preco.margem * 100, 0)}%</p> : null}>
            <input className="field-input" value={form.valorServico} onChange={(e) => { precoTocado.current = true; set("valorServico", e.target.value); }} placeholder="Ex.: 5.000,00" />
          </Campo>
          <Campo className="sm:col-span-2" label="Equipamento / carregador (R$)" hint={<><p className="mt-1 hint">0 = fornecido pelo cliente.</p></>}>
            <input className="field-input" value={form.valorEquipamento} onChange={(e) => set("valorEquipamento", e.target.value)} />
          </Campo>
          <div className="sm:col-span-2 flex items-end">
            <div className="w-full rounded-md bg-gta-navy p-2 text-white shadow-sm">
              <div className="text-xs text-slate-300">Total ao cliente</div>
              <div className="mt-0.5 text-lg font-bold">{brl(totalCliente)}</div>
            </div>
          </div>
        </div>

        {preco && (
          <div className="mt-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">Composição do faturamento (uso interno)</p>
            <div className="mt-2 grid grid-cols-2 gap-3 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-4 dark:bg-slate-900/50">
              <Kpi label="Custo materiais" value={brl(preco.custoMateriais)} />
              <Kpi label="Instalação" value={brl(preco.maoObra)} />
              <Kpi label="Equipe GTA" value={brl(preco.custoEquipe)} />
              <Kpi label="Custo geral" value={brl(preco.custoGeral)} />
              <Kpi label="Fator K (markup)" value={`× ${nf(preco.fatorK, 2)}`} />
              <Kpi label="Faturamento" value={brl(preco.preco)} destaque />
              <Kpi label="Impostos" value={brl(preco.impostos)} />
              <Kpi label="Lucro líquido" value={brl(preco.lucro)} />
              <Kpi label="Margem líquida" value={`${nf(preco.margem * 100, 1)}%`} destaque />
            </div>
            <p className="mt-1 hint">
              Faturamento = custo geral × Fator K. O custo dos materiais vem da lista editável acima. Ajuste o Fator K e os impostos em “Parâmetros de preço”.
            </p>
          </div>
        )}
      </section>

      <EquipeResponsavelCard estado={equipe} />
      <EquipeResponsavelCard estado={equipeOrc} />

      {preco && (
        <DetalhamentoPreco
          projeto={equipe}
          orcamento={equipeOrc}
          baseCent={Math.round(preco.preco * 100)}
          precoSemEquipeCent={Math.round(preco.precoSemEquipe * 100)}
          repasses={
            parseBR(form.valorEquipamento) > 0
              ? [{ rotulo: "Carregador (equipamento)", valor: parseBR(form.valorEquipamento) }]
              : []
          }
          custos={[
            { rotulo: "Materiais", valor: preco.custoMateriais },
            { rotulo: "Instalação (mão de obra)", valor: preco.maoObra },
            { rotulo: "Impostos", valor: preco.impostos },
          ]}
        />
      )}

      <CondicoesPagamento total={totalCliente} value={cond} onChange={setCond} />

      {/* Textos */}
      <details className="section-card">
        <summary className="cursor-pointer text-sm font-semibold text-gta-navy dark:text-slate-100">Textos da proposta (opcional)</summary>
        <div className="mt-4 space-y-3">
          <Campo label="Subtítulo do cabeçalho"><input className="field-input" value={form.subtitulo} onChange={(e) => set("subtitulo", e.target.value)} /></Campo>
          <Campo label="Objeto"><textarea className="field-input min-h-[60px]" value={form.objeto} onChange={(e) => set("objeto", e.target.value)} /></Campo>
          <Campo label="Texto do objetivo"><textarea className="field-input min-h-[90px]" value={form.textoObjetivo} onChange={(e) => set("textoObjetivo", e.target.value)} /></Campo>
          <Campo label="Prazo de execução"><input className="field-input" value={form.prazoExecucao} onChange={(e) => set("prazoExecucao", e.target.value)} /></Campo>
          <p className="hint">A forma de pagamento é montada na seção “Condições de pagamento” acima.</p>
        </div>
      </details>

      {/* Parâmetros */}
      <details className="section-card">
        <summary className="cursor-pointer text-sm font-semibold text-gta-navy dark:text-slate-100">Parâmetros de preço (mão de obra, Fator K, impostos)</summary>
        <p className="mt-2 text-xs text-slate-600 dark:text-slate-400">Faturamento = (materiais + mão de obra) × Fator K. Padrão GTA: Fator K 1,65 e impostos 7,01% → margem líquida ≈ 30%. Ao salvar, valem para todos os próximos cálculos.</p>
        <div className="mt-4"><CarregadorParamsForm onSaved={aplicarParams} /></div>
      </details>

      {/* Ações */}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-secondary" onClick={() => salvar(false)} disabled={salvando}>{salvando ? "Salvando…" : savedId ? "Salvar alterações" : "Salvar proposta"}</button>
        <BotoesGerar gerando={gerando ? formato : null} onGerar={gerar} disabled={!sizing || parseBR(form.valorServico) <= 0} />
        <BaixarPlanilhaButton serviceKey="carregador" disabled={!sizing} nome={`carregador-${form.clienteNome || "proposta"}`} dados={() => ({
          cliente: form.clienteNome,
          sizing: sizing ? { potenciaKw: parseBR(form.potenciaKw), corrente: sizing.correnteProjeto, disjuntor: sizing.disjuntorA, secaoCabo: sizing.secaoMm2, dr: `Tipo ${sizing.drTipo}` } : undefined,
          materiais: materiais.map((m) => ({ descricao: m.descricao, unidade: m.unidade, qtd: parseBR(m.qtd), precoUnit: parseBR(m.precoUnit) })),
          maoObraPorPonto: params?.maoObraPorPonto ?? 800,
          qtdPontos: Math.max(1, form.qtdPontos),
          fatorK: params?.fatorK ?? 1.65,
          aliqImpostos: params?.aliqImpostos ?? 0.0701,
        })} />
        <button className="btn-secondary" disabled={!sizing} onClick={() => {
          if (!sizing) return;
          const ref = buildReference("EV", form.clienteNome, form.referenciaSeq, new Date().getFullYear());
          const g = svgUnifilarEV({
            cliente: form.clienteNome || "Cliente",
            referencia: ref,
            potenciaKw: form.potenciaKw,
            sizing,
            qtdPontos: Math.max(1, form.qtdPontos),
            distanciaM: parseBR(form.distanciaM),
          });
          const blob = new Blob([g.svg], { type: "image/svg+xml" });
          const url = URL.createObjectURL(blob);
          const a = Object.assign(document.createElement("a"), { href: url, download: `Diagrama Unifilar EV — ${form.clienteNome || "proposta"}.svg` });
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 4000);
        }}>
          <FileText className="inline-block mr-1 h-4 w-4" />Diagrama unifilar
        </button>
        <button className="btn-link" onClick={() => router.push("/propostas")}>Ver propostas</button>
        {status && <span className="text-sm text-green-600 dark:text-green-400">{status}</span>}
      </div>
    </div>
  );
}
