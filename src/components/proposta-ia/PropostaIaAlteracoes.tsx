"use client";

import Link from "next/link";
import type { FormatoDocumento } from "@/lib/documento/entregar";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, ImageIcon, Loader2, Paperclip, Send, X } from "lucide-react";
import { Alert } from "@/components/ui";
import { useEdicaoPendente } from "@/components/useAvisoNaoSalvo";
import { formatBRL } from "@/lib/format";
import { SERVICO_IA, type Proposta } from "@/lib/propostas/types";
import { configuradorDoTipo } from "@/lib/proposta-ia/catalogo";
import { ACCEPT } from "@/lib/proposta-ia/anexos";
import { ANEXO_MAX_BYTES, ANEXO_MAX_QTD, MAX_CARACTERES_PEDIDO } from "@/lib/proposta-ia/config";
import { lerDados, todosOsAnexos, totalDosItens, type AnexoProposta, type MensagemConversa } from "@/lib/proposta-ia/estado";
import { LeitorDocx } from "./LeitorDocx";
import { buscarProposta, enviarAnexo, gerarPropostaFinal, urlPrevia } from "./acoes";

const hora = (iso: string) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/**
 * Página 2 da proposta com IA: a prévia do documento em cima e, embaixo, a
 * conversa de alterações. Cada pedido devolve o texto inteiro já alterado, e a
 * prévia é refeita. Quando estiver bom, "Está bom assim" gera pelo fluxo normal.
 */
export function PropostaIaAlteracoes({ propostaId }: { propostaId: string }) {
  const router = useRouter();
  const [proposta, setProposta] = useState<Proposta | null>(null);
  const [conversa, setConversa] = useState<MensagemConversa[]>([]);
  const [pedido, setPedido] = useState("");
  /** Arquivos já enviados, que vão junto com o próximo pedido. */
  const [anexos, setAnexos] = useState<AnexoProposta[]>([]);
  const [enviandoAnexo, setEnviandoAnexo] = useState<string | null>(null);
  const campoArquivo = useRef<HTMLInputElement>(null);
  const [enviando, setEnviando] = useState(false);
  const [versao, setVersao] = useState(0);
  const [erro, setErro] = useState<string | null>(null);
  const [gerando, setGerando] = useState<FormatoDocumento | null>(null);
  const [gerada, setGerada] = useState(false);
  /** Como saiu a última geração desta tela: muda o aviso de "baixado" para a impressão. */
  const [formatoGerado, setFormatoGerado] = useState<FormatoDocumento>("docx");
  const [carregando, setCarregando] = useState(true);
  const controle = useRef<AbortController | null>(null);
  const fimDaConversa = useRef<HTMLDivElement>(null);
  // Texto digitado e não enviado: avisa antes de sair da página.
  const edicao = useEdicaoPendente();

  useEffect(() => {
    buscarProposta(propostaId)
      .then((p) => {
        // Já levada para o configurador: abre lá.
        if (p.serviceKey !== SERVICO_IA) {
          router.replace(`/nova/${p.serviceKey}?proposta=${p.id}`);
          return;
        }
        const d = lerDados(p.dados);
        if (!d.rascunho) throw new Error("Esta proposta ainda não foi redigida. Preencha o formulário primeiro.");
        // Serviço com configurador não recebe alterações de texto: a revisão leva ao configurador.
        if (configuradorDoTipo(d.tipoServico ?? "")) {
          router.replace(`/nova/${SERVICO_IA}?proposta=${p.id}`);
          return;
        }
        setProposta(p);
        setConversa(d.conversa);
        setGerada(p.status === "gerada");
      })
      .catch((e) => setErro(e instanceof Error ? e.message : "Não foi possível abrir a proposta."))
      .finally(() => setCarregando(false));
  }, [propostaId, router]);

  useEffect(() => {
    fimDaConversa.current?.scrollIntoView({ block: "nearest" });
  }, [conversa.length, enviando]);

  async function anexar(arquivos: FileList | null) {
    if (!arquivos?.length || !proposta) return;
    setErro(null);
    let cabem = ANEXO_MAX_QTD - todosOsAnexos(lerDados(proposta.dados)).length - anexos.length;
    for (const arquivo of Array.from(arquivos)) {
      if (cabem <= 0) {
        setErro(`No máximo ${ANEXO_MAX_QTD} anexos por proposta, somando os do formulário e os das alterações.`);
        break;
      }
      setEnviandoAnexo(arquivo.name);
      try {
        const anexo = await enviarAnexo(arquivo);
        edicao.marcarEditado();
        setAnexos((a) => [...a, anexo]);
        cabem--;
      } catch (e) {
        setErro(e instanceof Error ? `${arquivo.name}: ${e.message}` : "Falha ao enviar o anexo.");
      }
    }
    setEnviandoAnexo(null);
    if (campoArquivo.current) campoArquivo.current.value = "";
  }

  async function enviar() {
    const texto = pedido.trim();
    if (texto.length < 3 || !proposta || enviandoAnexo) return;
    setErro(null);
    setEnviando(true);
    const c = new AbortController();
    controle.current = c;
    try {
      const res = await fetch(`/api/proposta-ia/${proposta.id}/alterar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pedido: texto, anexos }),
        signal: c.signal,
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error ?? "Não foi possível aplicar a alteração.");
      const p = d.proposta as Proposta;
      setProposta(p);
      setConversa(lerDados(p.dados).conversa);
      setPedido("");
      setAnexos([]);
      edicao.marcarSalvo();
      setGerada(false);
      setVersao((v) => v + 1);
    } catch (e) {
      // O pedido continua no campo para tentar de novo.
      if (!c.signal.aborted) setErro(e instanceof Error ? e.message : "Não foi possível aplicar a alteração.");
    } finally {
      controle.current = null;
      setEnviando(false);
    }
  }

  async function gerar(formato: FormatoDocumento = "docx") {
    if (!proposta) return;
    setGerando(formato);
    setErro(null);
    try {
      await gerarPropostaFinal(await buscarProposta(proposta.id), formato);
      setGerada(true);
      setFormatoGerado(formato);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Falha ao gerar o documento.");
    } finally {
      setGerando(null);
    }
  }

  if (carregando) {
    return (
      <p className="subtitle" role="status">
        Carregando a proposta…
      </p>
    );
  }
  if (!proposta) {
    return (
      <div className="space-y-4">
        {erro && <Alert tone="red">{erro}</Alert>}
        <Link href={`/nova/${SERVICO_IA}`} className="btn-secondary">
          Ir para o formulário
        </Link>
      </div>
    );
  }

  const d = lerDados(proposta.dados);
  const total = d.rascunho ? totalDosItens(d.rascunho.itens) : 0;

  return (
    <div className="space-y-6">
      <section className="section-card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="section-title">Prévia da proposta</h2>
            <p className="mt-1 subtitle">
              {proposta.cliente}
              {d.tipoServico && <> · {d.tipoServico}</>} · {formatBRL(total)}
              {proposta.referencia && <> · <span className="font-mono text-xs">{proposta.referencia}</span></>}
            </p>
          </div>
          <a href={`${urlPrevia(proposta.id)}?baixar=1`} className="btn-ghost">
            Baixar prévia
          </a>
        </div>
        <LeitorDocx url={urlPrevia(proposta.id)} versao={versao} className="mt-4 h-[60vh] min-h-[380px]" />
      </section>

      <section className="section-card">
        <h2 className="section-title">Alterações</h2>
        <p className="mt-1 subtitle">Peça o que precisa mudar, em linguagem comum. O texto volta inteiro, com a alteração aplicada, e a prévia é atualizada.</p>

        <div className="mt-4 max-h-[40vh] space-y-3 overflow-y-auto pr-1" aria-live="polite">
          {conversa.map((m, i) => (
            <div key={i} className={`flex ${m.papel === "pessoa" ? "justify-end" : "justify-start"}`}>
              <div
                className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${
                  m.papel === "pessoa"
                    ? "bg-gta-indigo text-white"
                    : "bg-slate-100 text-slate-800 dark:bg-slate-700 dark:text-slate-100"
                }`}
              >
                {m.texto}
                {m.anexos && m.anexos.length > 0 && (
                  <ul className="mt-1.5 space-y-0.5">
                    {m.anexos.map((a) => (
                      <li key={a.fileId} className="flex items-center gap-1.5 text-xs">
                        <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span className="min-w-0 truncate">{a.nome}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className={`mt-1 text-[11px] ${m.papel === "pessoa" ? "text-indigo-100" : "text-slate-500 dark:text-slate-300"}`}>{hora(m.em)}</div>
              </div>
            </div>
          ))}
          {enviando && (
            <div className="flex justify-start">
              <div className="flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-600 dark:bg-slate-700 dark:text-slate-200" role="status">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                Aplicando a alteração… pode levar até 2 minutos.
              </div>
            </div>
          )}
          <div ref={fimDaConversa} />
        </div>

        {erro && <Alert tone="red" className="mt-4">{erro}</Alert>}

        <form
          className="mt-4"
          onSubmit={(e) => {
            e.preventDefault();
            enviar();
          }}
        >
          <label htmlFor="pedido-alteracao" className="field-label">
            O que precisa mudar?
          </label>
          <textarea
            id="pedido-alteracao"
            className="field-input min-h-[90px]"
            maxLength={MAX_CARACTERES_PEDIDO}
            value={pedido}
            disabled={enviando}
            onChange={(e) => {
              setPedido(e.target.value);
              if (e.target.value.trim()) edicao.marcarEditado();
              else edicao.marcarSalvo();
            }}
            onKeyDown={(e) => {
              // Ctrl+Enter envia; Enter sozinho quebra a linha.
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                enviar();
              }
            }}
            placeholder="Ex.: Inclua a emissão de ART no escopo e deixe o prazo em 20 dias úteis."
          />
          {anexos.length > 0 && (
            <ul className="mt-2 space-y-1.5" aria-label="Arquivos que vão com o pedido">
              {anexos.map((a) => (
                <li key={a.fileId} className="flex items-center gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 text-sm dark:border-slate-700">
                  {a.tipo === "pdf" ? <FileText className="h-4 w-4 shrink-0 text-slate-500" aria-hidden /> : <ImageIcon className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />}
                  <span className="min-w-0 flex-1 truncate">{a.nome}</span>
                  <button
                    type="button"
                    className="shrink-0 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-red-600 dark:hover:bg-slate-800"
                    aria-label={`Remover ${a.nome}`}
                    disabled={enviando}
                    onClick={() => setAnexos((lista) => lista.filter((x) => x.fileId !== a.fileId))}
                  >
                    <X className="h-4 w-4" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input ref={campoArquivo} type="file" accept={ACCEPT} multiple className="sr-only" id="anexos-alteracao" onChange={(e) => anexar(e.target.files)} />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {enviando ? (
              <button type="button" className="btn-secondary" onClick={() => controle.current?.abort()}>
                Cancelar
              </button>
            ) : (
              <button type="submit" className="btn-primary" disabled={pedido.trim().length < 3 || !!enviandoAnexo}>
                <Send className="h-4 w-4" aria-hidden />
                Enviar pedido
              </button>
            )}
            <label
              htmlFor="anexos-alteracao"
              className={`btn-secondary inline-flex cursor-pointer ${enviando || enviandoAnexo ? "pointer-events-none opacity-60" : ""}`}
            >
              {enviandoAnexo ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Paperclip className="h-4 w-4" aria-hidden />}
              {enviandoAnexo ? `Enviando ${enviandoAnexo}…` : "Anexar arquivo"}
            </label>
            <span className="hint">
              Fotos, plantas ou PDFs, até {ANEXO_MAX_BYTES / 1024 / 1024} MB cada. Ctrl+Enter também envia.
            </span>
          </div>
        </form>
      </section>

      {gerada && (
        <Alert tone="green" titulo="Proposta gerada.">
          {formatoGerado === "pdf" ? "Na janela de impressão, escolha “Salvar como PDF”. A proposta" : "O documento foi baixado e a proposta"} está no{" "}
          <Link href="/propostas" className="underline">histórico</Link>, pronta para enviar à aprovação.
        </Alert>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" onClick={() => gerar("docx")} disabled={gerando !== null || enviando}>
          {gerando === "docx" ? "Gerando…" : gerada ? "Gerar de novo" : "Está bom assim — gerar proposta"}
        </button>
        <button className="btn-secondary" onClick={() => gerar("pdf")} disabled={gerando !== null || enviando}>
          {gerando === "pdf" ? "Gerando…" : "Gerar PDF"}
        </button>
        <Link href={`/nova/${SERVICO_IA}?proposta=${proposta.id}`} className="btn-link">
          Voltar à revisão
        </Link>
      </div>
    </div>
  );
}
