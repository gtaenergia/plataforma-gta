"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Eye, EyeOff, FileText, RefreshCw, ScrollText } from "lucide-react";
import { Alert, Marca, SectionCard, type Tone } from "@/components/ui";
import { PreviaMarkdown } from "@/components/admin/PreviaMarkdown";
import { nomeParaBaixar } from "@/lib/assistente/conhecimento";
import type { DocumentoNoPainel } from "@/lib/documentos/consulta-da-assistente";
import { naAssistente, rotuloDaLeitura, type ResumoDaLeitura } from "@/lib/documentos/na-assistente";

/**
 * Os documentos de Documentos na assistente (Painel do administrador ›
 * Conhecimento da assistente): a situação da leitura de cada um, o texto lido,
 * ler de novo e tirar da assistente sem excluir o documento (decisão do dono,
 * 19/12/2026). As regras estão em `lib/documentos/na-assistente.ts`.
 */

type Visor = { id: string; titulo: string; conteudo: string | null };

/** Enquanto houver leitura em curso, a lista se atualiza sozinha neste intervalo. */
const ATUALIZAR_A_CADA_MS = 8_000;
/** Atualizações seguidas sem nada mudar (cerca de 4 minutos) antes de a lista parar de se atualizar sozinha. */
const MAX_ATUALIZACOES_SEM_MUDANCA = 30;

const numero = (n: number) => n.toLocaleString("pt-BR");
const emCurso = (l: ResumoDaLeitura | null) => !l || l.situacao === "na_fila" || l.situacao === "lendo";

async function pedir<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error("Sem conexão com o servidor.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? "Não foi possível concluir a operação.");
  return data as T;
}

function situacao(l: ResumoDaLeitura | null): { tone: Tone; rotulo: string } {
  if (!l) return { tone: "indigo", rotulo: "Na fila" };
  if (l.fora) return { tone: "slate", rotulo: rotuloDaLeitura(l) };
  if (l.situacao === "pronta") return { tone: "green", rotulo: rotuloDaLeitura(l) };
  if (l.situacao === "falhou") return { tone: "red", rotulo: rotuloDaLeitura(l) };
  if (l.situacao === "sem_leitura") return { tone: "amber", rotulo: rotuloDaLeitura(l) };
  return { tone: "indigo", rotulo: rotuloDaLeitura(l) };
}

function contagem(documentos: DocumentoNoPainel[]): string {
  const total = documentos.length;
  const prontos = documentos.filter((d) => d.leitura && naAssistente(d.leitura)).length;
  return `${total} ${total === 1 ? "documento" : "documentos"}, ${prontos} na assistente`;
}

/** Os marcadores de página da transcrição viram uma linha visível na prévia. */
const comPaginas = (texto: string) => texto.replace(/^<!-- página (\d+) -->$/gm, "_Página $1_");

function baixar(titulo: string, conteudo: string) {
  const url = URL.createObjectURL(new Blob([`${conteudo}\n`], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nomeParaBaixar(titulo);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** `inicial` nulo: a lista não pôde ser carregada (a seção mostra o erro, e o resto da página segue). */
export function DocumentosNaAssistente({ inicial, leituraHabilitada }: { inicial: DocumentoNoPainel[] | null; leituraHabilitada: boolean }) {
  if (inicial === null) {
    return (
      <SectionCard title="Documentos">
        <Alert tone="red">Os documentos não puderam ser carregados agora. Recarregue a página em instantes.</Alert>
      </SectionCard>
    );
  }
  return <ListaDosDocumentos inicial={inicial} leituraHabilitada={leituraHabilitada} />;
}

function ListaDosDocumentos({ inicial, leituraHabilitada }: { inicial: DocumentoNoPainel[]; leituraHabilitada: boolean }) {
  const [documentos, setDocumentos] = useState(inicial);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [visor, setVisor] = useState<Visor | null>(null);
  const visorRef = useRef<HTMLDivElement>(null);

  // A lista se atualiza sozinha enquanto há leitura em curso — e só se a leitura está ligada e algo ainda muda.
  const [habilitada, setHabilitada] = useState(leituraHabilitada);
  const [parada, setParada] = useState(false);
  const ultima = useRef(JSON.stringify(inicial));
  const semMudanca = useRef(0);
  const haEmCurso = habilitada && !parada && documentos.some((d) => emCurso(d.leitura));
  useEffect(() => {
    if (!haEmCurso) return;
    const t = setInterval(() => {
      pedir<{ documentos: DocumentoNoPainel[]; leituraHabilitada: boolean }>("/api/admin/conhecimento/documentos")
        .then((r) => {
          setHabilitada(r.leituraHabilitada);
          const nova = JSON.stringify(r.documentos);
          if (nova === ultima.current) {
            semMudanca.current += 1;
            if (semMudanca.current >= MAX_ATUALIZACOES_SEM_MUDANCA) setParada(true);
            return;
          }
          ultima.current = nova;
          semMudanca.current = 0;
          setDocumentos(r.documentos);
        })
        .catch(() => undefined);
    }, ATUALIZAR_A_CADA_MS);
    return () => clearInterval(t);
  }, [haEmCurso]);
  const voltarAAtualizar = () => {
    semMudanca.current = 0;
    setParada(false);
  };

  useEffect(() => {
    if (visor) visorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [visor?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const trocarLeitura = (id: string, leitura: ResumoDaLeitura | null) => setDocumentos((l) => l.map((d) => (d.id === id ? { ...d, leitura } : d)));

  function limparMensagens() {
    setErro(null);
    setAviso(null);
  }

  async function verTexto(d: DocumentoNoPainel) {
    if (visor?.id === d.id) return;
    limparMensagens();
    setVisor({ id: d.id, titulo: d.titulo, conteudo: null });
    try {
      const r = await pedir<{ titulo: string; conteudo: string; leitura: ResumoDaLeitura }>(`/api/admin/conhecimento/documentos/${d.id}`);
      setVisor((v) => (v?.id === d.id ? { id: d.id, titulo: r.titulo, conteudo: r.conteudo } : v));
      trocarLeitura(d.id, r.leitura);
    } catch (e) {
      setVisor(null);
      setErro(e instanceof Error ? e.message : "Não foi possível abrir o texto lido.");
    }
  }

  async function lerDeNovo(d: DocumentoNoPainel) {
    if (!confirm(`Ler “${d.titulo}” de novo? O texto lido hoje é refeito do começo.`)) return;
    limparMensagens();
    setOcupado(d.id);
    try {
      const { leitura } = await pedir<{ leitura: ResumoDaLeitura | null }>(`/api/admin/conhecimento/documentos/${d.id}`, { method: "POST" });
      trocarLeitura(d.id, leitura);
      voltarAAtualizar();
      if (visor?.id === d.id) setVisor(null);
      setAviso(`“${d.titulo}” entrou na fila para ser lido de novo.`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível pedir a leitura.");
    } finally {
      setOcupado(null);
    }
  }

  async function alternarFora(d: DocumentoNoPainel) {
    if (!d.leitura) return;
    const fora = !d.leitura.fora;
    limparMensagens();
    setOcupado(d.id);
    try {
      const { leitura } = await pedir<{ leitura: ResumoDaLeitura | null }>(`/api/admin/conhecimento/documentos/${d.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fora }),
      });
      trocarLeitura(d.id, leitura);
      setAviso(fora ? `“${d.titulo}” saiu da assistente; continua em Documentos.` : `“${d.titulo}” voltou para a assistente.`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível alterar o documento.");
    } finally {
      setOcupado(null);
    }
  }

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}
      {aviso && <p className="text-sm text-slate-700 dark:text-slate-300" role="status">{aviso}</p>}

      {visor && (
        <div ref={visorRef} className="scroll-mt-4">
          <section className="section-card-destaque" aria-labelledby="documento-lido-titulo">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h2 id="documento-lido-titulo" className="section-title">Texto lido: {visor.titulo}</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => visor.conteudo !== null && baixar(visor.titulo, visor.conteudo)}
                  disabled={visor.conteudo === null}
                >
                  <Download className="h-4 w-4" aria-hidden /> Baixar o .md
                </button>
                <button type="button" className="btn-secondary" onClick={() => setVisor(null)}>
                  Fechar
                </button>
              </div>
            </div>
            <div className="subcard mt-4 h-[60vh] overflow-auto md:h-[32rem]">
              {visor.conteudo === null ? <p className="hint">Carregando…</p> : <PreviaMarkdown texto={comPaginas(visor.conteudo)} semLinks />}
            </div>
          </section>
        </div>
      )}

      <SectionCard title="Documentos" subtitle={documentos.length ? contagem(documentos) : undefined}>
        {documentos.length === 0 ? (
          <p className="hint">Nenhum documento em Documentos.</p>
        ) : (
          <ul className="space-y-2">
            {documentos.map((d) => {
              const s = situacao(d.leitura);
              const l = d.leitura;
              const pronta = l?.situacao === "pronta";
              return (
                <li key={d.id} className={visor?.id === d.id ? "subcard-destaque !p-3" : "subcard !p-3"}>
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                      <div className="min-w-0">
                        <p className="font-medium text-gta-navy dark:text-slate-100">{d.titulo}</p>
                        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                          <Marca tone={s.tone}>{s.rotulo}</Marca>
                          {d.categoria && <span className="text-slate-600 dark:text-slate-400">{d.categoria}</span>}
                        </p>
                        {pronta && l && (
                          <p className="text-sm text-slate-700 dark:text-slate-300">{l.descricao}</p>
                        )}
                        {l && (l.situacao === "falhou" || l.situacao === "sem_leitura") && l.motivo && <p className="hint">{l.motivo}</p>}
                        {pronta && l && (
                          <p className="hint">
                            {numero(l.caracteres)} caracteres{l.lidoEm ? ` · Lido em ${new Date(l.lidoEm).toLocaleDateString("pt-BR")}` : ""}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        className="icon-btn icon-btn-neutro"
                        onClick={() => void verTexto(d)}
                        disabled={!l || l.caracteres === 0}
                        aria-label={`Ver o texto lido: ${d.titulo}`}
                        title="Ver o texto lido"
                      >
                        <ScrollText className="h-4 w-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-neutro"
                        onClick={() => void lerDeNovo(d)}
                        disabled={ocupado !== null || !l}
                        aria-label={`Ler de novo: ${d.titulo}`}
                        title="Ler de novo"
                      >
                        <RefreshCw className="h-4 w-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-neutro"
                        onClick={() => void alternarFora(d)}
                        disabled={ocupado !== null || !l}
                        aria-label={l?.fora ? `Devolver à assistente: ${d.titulo}` : `Tirar da assistente: ${d.titulo}`}
                        title={l?.fora ? "Devolver à assistente" : "Tirar da assistente"}
                      >
                        {l?.fora ? <Eye className="h-4 w-4" aria-hidden /> : <EyeOff className="h-4 w-4" aria-hidden />}
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
