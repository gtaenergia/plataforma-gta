"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, ImageIcon, Loader2, Paperclip, X } from "lucide-react";
import { ClienteInput } from "@/components/clientes/ClienteInput";
import { CondicoesPagamento, COND_PADRAO, type CondPag } from "@/components/CondicoesPagamento";
import { Campo } from "@/components/Campo";
import { Combobox } from "@/components/Combobox";
import { Alert } from "@/components/ui";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { formatBRL, formatDecimal, parseNumber } from "@/lib/format";
import { SERVICO_IA, type Proposta } from "@/lib/propostas/types";
import { ACCEPT } from "@/lib/proposta-ia/anexos";
import { TIPOS_SERVICO, tipoDoCatalogo } from "@/lib/proposta-ia/catalogo";
import type { ResumoSolar } from "@/lib/proposta-ia/preparo";
import { ANEXO_MAX_BYTES, ANEXO_MAX_QTD, MAX_CARACTERES_DESCRICAO } from "@/lib/proposta-ia/config";
import { formularioSchema, lerDados, preparoSchema, type AnexoProposta } from "@/lib/proposta-ia/estado";
import { LeitorDocx } from "./LeitorDocx";
import { ResumoDoPreparo } from "./ResumoDoPreparo";
import { buscarProposta, gerarPropostaFinal, urlPrevia } from "./acoes";

/** O engenheiro que o molde já trazia fixo: continua sendo o padrão. */
const ENGENHEIRO_PADRAO = "Tito Alves Pereira";
const HOJE = new Date().toISOString().slice(0, 10);
const ROTULOS_TIPO = TIPOS_SERVICO.map((t) => t.label);

type Vals = {
  clienteNome: string;
  cidadeUf: string;
  localAtividade: string;
  engenheiroResponsavel: string;
  tipoServico: string;
  valor: string;
  prazoExecucao: string;
  validadeDias: string;
  dataEmissao: string;
  referenciaSeq: string;
  descricao: string;
};

const INICIAL: Vals = {
  clienteNome: "",
  cidadeUf: "",
  localAtividade: "",
  engenheiroResponsavel: ENGENHEIRO_PADRAO,
  tipoServico: "",
  valor: "",
  prazoExecucao: "",
  validadeDias: "20",
  dataEmissao: HOJE,
  referenciaSeq: "1",
  descricao: "",
};

type Etapa = "carregando" | "formulario" | "redigindo" | "revisao" | "preparado";

const tamanho = (b: number) => (b >= 1024 * 1024 ? `${formatDecimal(b / 1024 / 1024, 1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/**
 * Página 1 da proposta com IA: o formulário-base de qualquer proposta da GTA
 * e, depois de redigida, a revisão — a prévia do documento com "Está bom
 * assim" (gera pelo fluxo normal) ou "Preciso de alterações" (página 2).
 *
 * Serviço com configurador (Solar, subestação, SPDA…) não vira texto livre: o
 * formulário prepara o configurador dele, que calcula o preço e, no Solar, a
 * simulação de geração, a economia e o gráfico do documento.
 */
export function PropostaIaFormulario({ propostaId }: { propostaId?: string }) {
  const router = useRouter();
  const edicao = useEdicaoPendente();
  const [form, setForm] = useState<Vals>(INICIAL);
  const [cond, setCond] = useState<CondPag>(COND_PADRAO);
  const [anexos, setAnexos] = useState<AnexoProposta[]>([]);
  const [enviandoAnexo, setEnviandoAnexo] = useState<string | null>(null);
  const [engenheiros, setEngenheiros] = useState<string[]>([ENGENHEIRO_PADRAO]);
  const [proposta, setProposta] = useState<Proposta | null>(null);
  const [etapa, setEtapa] = useState<Etapa>(propostaId ? "carregando" : "formulario");
  const [recado, setRecado] = useState("");
  const [versao, setVersao] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [gerando, setGerando] = useState(false);
  const [gerada, setGerada] = useState(false);
  const [preparo, setPreparo] = useState<{ destino: string; resumo: ResumoSolar } | null>(null);
  const pedido = useRef<AbortController | null>(null);
  const campoArquivo = useRef<HTMLInputElement>(null);

  const set = (k: keyof Vals, v: string) => {
    edicao.marcarEditado();
    setForm((f) => ({ ...f, [k]: v }));
  };

  useEffect(() => {
    fetch("/api/usuarios")
      .then((r) => r.json())
      .then((d) => {
        const nomes = ((d.usuarios ?? []) as { name?: string }[]).map((u) => (u.name ?? "").trim()).filter(Boolean);
        setEngenheiros([...new Set([ENGENHEIRO_PADRAO, ...nomes])]);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!propostaId) {
      fetch(`/api/propostas/proximo?serviceKey=${SERVICO_IA}`)
        .then((r) => r.json())
        .then((d) => d.seq && setForm((f) => ({ ...f, referenciaSeq: String(d.seq) })))
        .catch(() => {});
      return;
    }
    buscarProposta(propostaId)
      .then((p) => {
        // Já levada para o configurador: abre lá.
        if (p.serviceKey !== SERVICO_IA) {
          router.replace(`/nova/${p.serviceKey}?proposta=${p.id}`);
          return;
        }
        const d = lerDados(p.dados);
        setProposta(p);
        setForm((f) => ({
          ...f,
          clienteNome: d.clienteNome ?? p.cliente ?? "",
          cidadeUf: d.cidadeUf ?? "",
          localAtividade: d.localAtividade ?? "",
          engenheiroResponsavel: d.engenheiroResponsavel || f.engenheiroResponsavel,
          tipoServico: d.tipoServico ?? "",
          valor: d.valorTotal ? formatDecimal(d.valorTotal, 2) : "",
          prazoExecucao: d.prazoExecucao ?? "",
          validadeDias: d.validadeDias ? String(d.validadeDias) : f.validadeDias,
          dataEmissao: d.dataEmissao ?? f.dataEmissao,
          referenciaSeq: d.referenciaSeq ? String(d.referenciaSeq) : f.referenciaSeq,
          descricao: d.descricao ?? "",
        }));
        if (d.cond) setCond(d.cond as CondPag);
        if (d.anexos) setAnexos(d.anexos);
        const ultima = [...d.conversa].reverse().find((m) => m.papel === "plataforma");
        setRecado(ultima?.texto ?? "");
        setGerada(p.status === "gerada");
        setEtapa(d.rascunho ? "revisao" : "formulario");
        if (!d.rascunho) {
          fetch(`/api/propostas/proximo?serviceKey=${SERVICO_IA}`)
            .then((r) => r.json())
            .then((x) => !d.referenciaSeq && x.seq && setForm((f) => ({ ...f, referenciaSeq: String(x.seq) })))
            .catch(() => {});
        }
      })
      .catch((e) => {
        setErro(e instanceof Error ? e.message : "Não foi possível abrir a proposta.");
        setEtapa("formulario");
      });
  }, [propostaId, router]);

  const valor = parseNumber(form.valor);
  const doCatalogo = tipoDoCatalogo(form.tipoServico);
  const configurador = doCatalogo?.configurador;
  const ehSolar = configurador === "solar";

  async function anexar(arquivos: FileList | null) {
    if (!arquivos?.length) return;
    setErro(null);
    for (const arquivo of Array.from(arquivos)) {
      if (anexos.length >= ANEXO_MAX_QTD) {
        setErro(`No máximo ${ANEXO_MAX_QTD} anexos por proposta.`);
        break;
      }
      if (arquivo.size > ANEXO_MAX_BYTES) {
        setErro(`“${arquivo.name}” passa de ${ANEXO_MAX_BYTES / 1024 / 1024} MB. Reduza o tamanho e tente de novo.`);
        continue;
      }
      setEnviandoAnexo(arquivo.name);
      try {
        const corpo = new FormData();
        corpo.append("arquivo", arquivo);
        const res = await fetch("/api/proposta-ia/anexos", { method: "POST", body: corpo });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error ?? "Falha ao enviar o anexo.");
        edicao.marcarEditado();
        setAnexos((a) => [...a, d.anexo as AnexoProposta]);
      } catch (e) {
        setErro(e instanceof Error ? `${arquivo.name}: ${e.message}` : "Falha ao enviar o anexo.");
      }
    }
    setEnviandoAnexo(null);
    if (campoArquivo.current) campoArquivo.current.value = "";
  }

  async function redigir() {
    setErro(null);
    setAviso(null);
    const formulario = {
      clienteNome: form.clienteNome,
      cidadeUf: form.cidadeUf,
      localAtividade: form.localAtividade,
      engenheiroResponsavel: form.engenheiroResponsavel,
      tipoServico: form.tipoServico,
      valorTotal: valor,
      cond,
      prazoExecucao: form.prazoExecucao,
      validadeDias: form.validadeDias,
      dataEmissao: form.dataEmissao,
      referenciaSeq: form.referenciaSeq,
      descricao: form.descricao,
      anexos,
    };
    const conferido = formularioSchema.safeParse(formulario);
    if (!conferido.success) {
      setErro(conferido.error.issues[0]?.message ?? "Confira os campos do formulário.");
      return;
    }
    setEtapa("redigindo");
    const controle = new AbortController();
    pedido.current = controle;
    try {
      const res = await fetch("/api/proposta-ia/redigir", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ propostaId: proposta?.id ?? propostaId, formulario: conferido.data }),
        signal: controle.signal,
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? "Não foi possível redigir a proposta.");
      const p = d.proposta as Proposta;
      setProposta(p);
      setRecado(String(d.mensagem ?? ""));
      setVersao((v) => v + 1);
      setGerada(false);
      edicao.marcarSalvo();
      setEtapa("revisao");
      // A URL passa a apontar para a proposta: recarregar a página não perde o trabalho.
      if (!propostaId || propostaId !== p.id) router.replace(`/nova/${SERVICO_IA}?proposta=${p.id}`, { scroll: false });
    } catch (e) {
      setEtapa("formulario");
      if (controle.signal.aborted) setAviso("Redação cancelada. Os dados do formulário continuam aqui.");
      else setErro(e instanceof Error ? e.message : "Não foi possível redigir a proposta.");
    } finally {
      pedido.current = null;
    }
  }

  /** Serviço com configurador: prepara o rascunho dele (no Solar, lendo a fatura) e abre o configurador. */
  async function preparar() {
    const origem = etapa;
    setErro(null);
    setAviso(null);
    const conferido = preparoSchema.safeParse({
      clienteNome: form.clienteNome,
      cidadeUf: form.cidadeUf,
      localAtividade: form.localAtividade,
      engenheiroResponsavel: form.engenheiroResponsavel,
      tipoServico: form.tipoServico,
      valorTotal: 0,
      cond,
      prazoExecucao: form.prazoExecucao,
      validadeDias: form.validadeDias,
      dataEmissao: form.dataEmissao,
      referenciaSeq: form.referenciaSeq || "1",
      descricao: ehSolar ? form.descricao : "",
      anexos: ehSolar ? anexos : [],
    });
    if (!conferido.success) {
      setErro(conferido.error.issues[0]?.message ?? "Confira os campos do formulário.");
      return;
    }
    setEtapa("redigindo");
    const controle = new AbortController();
    pedido.current = controle;
    try {
      const res = await fetch("/api/proposta-ia/preparar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ propostaId: proposta?.id ?? propostaId, formulario: conferido.data }),
        signal: controle.signal,
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? "Não foi possível preparar o configurador.");
      edicao.marcarSalvo();
      if (d.resumo) {
        setPreparo({ destino: d.destino as string, resumo: d.resumo as ResumoSolar });
        setEtapa("preparado");
      } else {
        router.push(d.destino as string);
      }
    } catch (e) {
      setEtapa(origem === "revisao" ? "revisao" : "formulario");
      if (controle.signal.aborted) setAviso("Preparação cancelada. Os dados do formulário continuam aqui.");
      else setErro(e instanceof Error ? e.message : "Não foi possível preparar o configurador.");
    } finally {
      pedido.current = null;
    }
  }

  async function gerar() {
    if (!proposta) return;
    setGerando(true);
    setErro(null);
    try {
      // Relida do servidor: o que vai para o documento é o texto gravado, não o desta tela.
      await gerarPropostaFinal(await buscarProposta(proposta.id));
      setGerada(true);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Falha ao gerar o documento.");
    } finally {
      setGerando(false);
    }
  }

  if (etapa === "carregando") {
    return (
      <p className="subtitle" role="status">
        Carregando a proposta…
      </p>
    );
  }

  if (etapa === "preparado" && preparo) {
    return <ResumoDoPreparo resumo={preparo.resumo} destino={preparo.destino} />;
  }

  if (etapa === "revisao" && proposta) {
    return (
      <div className="space-y-6">
        {erro && <Alert tone="red">{erro}</Alert>}
        <section className="section-card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="section-title">Confira a proposta</h2>
              <p className="mt-1 subtitle">
                {proposta.cliente}
                {form.tipoServico && <> · {form.tipoServico}</>}
                {proposta.referencia && <> · <span className="font-mono text-xs">{proposta.referencia}</span></>}
              </p>
            </div>
            <a href={`${urlPrevia(proposta.id)}?baixar=1`} className="btn-ghost">
              Baixar prévia
            </a>
          </div>
          {recado && <p className="mt-3 rounded-md bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-900/50 dark:text-slate-200">{recado}</p>}
          <LeitorDocx url={urlPrevia(proposta.id)} versao={versao} className="mt-4 h-[70vh] min-h-[420px]" />
        </section>

        {configurador ? (
          <Alert tone="amber" titulo="Este serviço é montado no configurador.">
            {ehSolar
              ? "O texto acima não traz o dimensionamento, a simulação de geração, a economia nem o gráfico que a proposta solar da GTA tem. Leve a proposta para o configurador Solar: com a fatura anexada ao formulário, ele já abre com o consumo, o município, a ligação, a distribuidora e a tarifa."
              : "O texto acima não usa o cálculo de preço da plataforma. Leve a proposta para o configurador do serviço: os dados do cliente, os prazos e o pagamento seguem com ela."}
          </Alert>
        ) : gerada ? (
          <Alert tone="green" titulo="Proposta gerada.">
            O documento foi baixado e a proposta está no <Link href="/propostas" className="underline">histórico</Link>, pronta para enviar à aprovação.
          </Alert>
        ) : (
          <p className="text-sm font-medium text-gta-navy dark:text-slate-100">A proposta está pronta para enviar ao cliente?</p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {configurador ? (
            <button className="btn-primary" onClick={preparar}>
              Levar para o configurador
            </button>
          ) : (
            <>
              <button className="btn-primary" onClick={gerar} disabled={gerando}>
                {gerando ? "Gerando…" : gerada ? "Gerar de novo" : "Está bom assim — gerar proposta"}
              </button>
              <Link href={`/nova/${SERVICO_IA}/alteracoes?proposta=${proposta.id}`} className="btn-secondary">
                Preciso de alterações
              </Link>
            </>
          )}
          <button
            className="btn-link"
            onClick={() => {
              if (!configurador) setAviso("Ao redigir de novo a partir do formulário, o texto atual e as alterações já pedidas são substituídos.");
              setEtapa("formulario");
            }}
          >
            Editar os dados do formulário
          </button>
        </div>
      </div>
    );
  }

  const redigindo = etapa === "redigindo";

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}
      {aviso && <Alert tone="indigo">{aviso}</Alert>}

      <fieldset disabled={redigindo} className="space-y-6">
        <section className="section-card">
          <h2 className="section-title">Cliente e local</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
            <Campo className="sm:col-span-3" label="Nome do cliente *">
              <ClienteInput value={form.clienteNome} onNome={(v) => set("clienteNome", v)} onCidadeUf={(v) => set("cidadeUf", v)} />
            </Campo>
            <Campo className="sm:col-span-3" label="Cidade/UF *">
              <input className="field-input" value={form.cidadeUf} onChange={(e) => set("cidadeUf", e.target.value)} placeholder="Ex.: Goiânia/GO" />
            </Campo>
            <Campo className="sm:col-span-6" label="Local / obra">
              <input className="field-input" value={form.localAtividade} onChange={(e) => set("localAtividade", e.target.value)} placeholder="Ex.: Galpão 2, Distrito Agroindustrial" />
            </Campo>
          </div>
        </section>

        <section className="section-card">
          <h2 className="section-title">Serviço</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
            <Campo
              className="sm:col-span-3"
              label="Tipo de serviço *"
              hint={<p className="mt-1 hint">Escolha da lista ou digite outro serviço.</p>}
            >
              <Combobox
                value={form.tipoServico}
                onChange={(v) => set("tipoServico", v)}
                options={ROTULOS_TIPO}
                placeholder="Escolher ou digitar…"
                rotuloNovo="Serviço personalizado: “{v}”"
              />
            </Campo>
            {!configurador && (
              <Campo className="sm:col-span-3" label="Engenheiro responsável *" hint={<p className="mt-1 hint">Sai nos dados da contratada, no fim da proposta.</p>}>
                <Combobox value={form.engenheiroResponsavel} onChange={(v) => set("engenheiroResponsavel", v)} options={engenheiros} placeholder="Escolher…" />
              </Campo>
            )}
          </div>
          {configurador && (
            <Alert tone="indigo" className="mt-4" titulo={ehSolar ? "A proposta solar é montada no configurador Solar." : "Este serviço é montado no configurador próprio."}>
              {ehSolar
                ? "Ele dimensiona o sistema, simula a geração mês a mês, calcula a economia e o retorno do investimento e põe o gráfico no documento. Anexe abaixo a fatura de energia do cliente: o histórico de consumo, o município, a ligação, a distribuidora e a tarifa já entram no configurador."
                : "Ele calcula o preço pela regra da plataforma. Os dados do cliente e os prazos abaixo já entram nele; o escopo, os valores e o pagamento são definidos lá."}
            </Alert>
          )}
        </section>

        <section className="section-card">
          <h2 className="section-title">{configurador ? "Prazos" : "Valor e prazos"}</h2>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-6">
            {!configurador && (
            <>
            <Campo className="sm:col-span-3" label="Valor total da proposta (R$) *" hint={<p className="mt-1 hint">É o único preço do documento: o texto não cria nem altera valores.</p>}>
              <input className="field-input" inputMode="decimal" value={form.valor} onChange={(e) => set("valor", e.target.value)} placeholder="Ex.: 12.500,00" />
            </Campo>
            <div className="flex items-end sm:col-span-3">
              <div className="w-full rounded-md bg-gta-navy p-2 text-white shadow-sm">
                <div className="text-xs text-slate-300">Total ao cliente</div>
                <div className="mt-0.5 text-lg font-bold">{formatBRL(valor)}</div>
              </div>
            </div>
            </>
            )}
            <Campo
              className="sm:col-span-6"
              label={configurador ? "Prazo de execução" : "Prazo de execução *"}
              hint={configurador ? <p className="mt-1 hint">Em branco, vale o prazo padrão do configurador.</p> : undefined}
            >
              <input className="field-input" value={form.prazoExecucao} onChange={(e) => set("prazoExecucao", e.target.value)} placeholder="Ex.: 30 a 45 dias após a aprovação da proposta" />
            </Campo>
            <Campo className="sm:col-span-2" label="Emissão">
              <input type="date" className="field-input" value={form.dataEmissao} onChange={(e) => set("dataEmissao", e.target.value)} />
            </Campo>
            <Campo className="sm:col-span-2" label="Validade (dias)">
              <input type="number" min={1} className="field-input" value={form.validadeDias} onChange={(e) => set("validadeDias", e.target.value)} />
            </Campo>
            {!configurador && (
              <Campo className="sm:col-span-2" label="Nº sequencial da referência">
                <input type="number" min={1} className="field-input" value={form.referenciaSeq} onChange={(e) => set("referenciaSeq", e.target.value)} />
              </Campo>
            )}
          </div>
        </section>

        {!configurador && <CondicoesPagamento total={valor} value={cond} onChange={(c) => { edicao.marcarEditado(); setCond(c); }} />}

        {(!configurador || ehSolar) && (
        <section className="section-card">
          <h2 className="section-title">{ehSolar ? "Fatura e informações do sistema" : "Descrição do serviço"}</h2>
          <p className="mt-1 subtitle">
            {ehSolar
              ? "Anexe a fatura de energia (PDF ou foto) com o histórico de consumo. Na descrição, informe o que souber: tipo de telhado, folga desejada sobre o consumo, valor do kit, potência dos módulos."
              : "Conte o que será feito, para quê e o que está ou não incluso. Quanto mais detalhe (equipamentos, quantidades, normas, exclusões), mais fiel sai o texto."}
          </p>
          <Campo
            className="mt-4"
            label={ehSolar ? "Descrição" : "Descrição *"}
            hint={
              <p className="mt-1 hint">
                {form.descricao.length.toLocaleString("pt-BR")} de {MAX_CARACTERES_DESCRICAO.toLocaleString("pt-BR")} caracteres
              </p>
            }
          >
            <textarea
              className="field-input min-h-[160px]"
              maxLength={MAX_CARACTERES_DESCRICAO}
              value={form.descricao}
              onChange={(e) => set("descricao", e.target.value)}
              placeholder={
                ehSolar
                  ? "Ex.: Residência com telhado colonial. Cliente pretende instalar ar-condicionado: prever 20% a mais de consumo."
                  : "Ex.: Inspeção termográfica dos quadros elétricos da fábrica (QGBT e 6 quadros de distribuição), com relatório indicando pontos quentes e recomendações. Não inclui correções."
              }
            />
          </Campo>

          <div className="mt-4">
            <div className="field-label">Anexos</div>
            <p className="hint">Fotos, plantas, diagramas ou documentos em PDF ou imagem, até {ANEXO_MAX_BYTES / 1024 / 1024} MB cada ({ANEXO_MAX_QTD} no máximo).</p>
            {anexos.length > 0 && (
              <ul className="mt-2 space-y-1.5">
                {anexos.map((a) => (
                  <li key={a.fileId} className="flex items-center gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700">
                    {a.tipo === "pdf" ? <FileText className="h-4 w-4 shrink-0 text-slate-500" aria-hidden /> : <ImageIcon className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />}
                    <span className="min-w-0 flex-1 truncate">{a.nome}</span>
                    <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{tamanho(a.tamanho)}</span>
                    <button
                      type="button"
                      className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-800"
                      aria-label={`Remover ${a.nome}`}
                      onClick={() => { edicao.marcarEditado(); setAnexos((lista) => lista.filter((x) => x.fileId !== a.fileId)); }}
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <input ref={campoArquivo} type="file" accept={ACCEPT} multiple className="sr-only" id="anexos-proposta-ia" onChange={(e) => anexar(e.target.files)} />
            <label
              htmlFor="anexos-proposta-ia"
              className={`btn-secondary mt-2 inline-flex cursor-pointer ${enviandoAnexo || anexos.length >= ANEXO_MAX_QTD ? "pointer-events-none opacity-60" : ""}`}
            >
              {enviandoAnexo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Paperclip className="h-4 w-4" aria-hidden />}
              {enviandoAnexo ? `Enviando ${enviandoAnexo}…` : "Anexar arquivos"}
            </label>
          </div>
        </section>
        )}
      </fieldset>

      {redigindo ? (
        <div className="section-card flex flex-wrap items-center gap-3" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-gta-indigo" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="font-medium text-gta-navy dark:text-slate-100">
              {configurador ? (ehSolar ? "Lendo a fatura e preparando o configurador…" : "Preparando o configurador…") : "Redigindo a proposta…"}
            </div>
            <p className="subtitle">
              {configurador && !ehSolar ? "Só um instante." : "Costuma levar de 30 segundos a 2 minutos. Não feche esta página."}
            </p>
          </div>
          <button className="btn-secondary" onClick={() => pedido.current?.abort()}>
            Cancelar
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {configurador ? (
            <button className="btn-primary" onClick={preparar} disabled={!!enviandoAnexo}>
              {ehSolar ? "Preparar no configurador Solar" : "Abrir no configurador"}
            </button>
          ) : (
            <button className="btn-primary" onClick={redigir} disabled={!!enviandoAnexo}>
              {proposta?.dados && lerDados(proposta.dados).rascunho ? "Redigir de novo" : "Redigir proposta"}
            </button>
          )}
          {proposta && lerDados(proposta.dados).rascunho && (
            <button className="btn-link" onClick={() => { setAviso(null); setEtapa("revisao"); }}>
              Voltar à proposta redigida
            </button>
          )}
        </div>
      )}
    </div>
  );
}
