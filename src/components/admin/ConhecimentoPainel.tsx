"use client";

import { useEffect, useRef, useState } from "react";
import { Download, Eye, EyeOff, FileText, Pencil, Plus, X } from "lucide-react";
import { Alert, Badge, Segmented, SectionCard } from "@/components/ui";
import { PreviaMarkdown } from "@/components/admin/PreviaMarkdown";
import { useAvisoNaoSalvo } from "@/components/useAvisoNaoSalvo";
import {
  EXTENSOES_CONHECIMENTO,
  MAX_CARACTERES_CONHECIMENTO,
  MAX_DESCRICAO_CONHECIMENTO,
  MAX_TITULO_CONHECIMENTO,
  nomeParaBaixar,
  ordenarPorTitulo,
  sugestaoDoArquivo,
  type ArquivoDeConhecimento,
  type ResumoDoConhecimento,
} from "@/lib/assistente/conhecimento";

/**
 * A base de conhecimento da assistente (Painel do administrador): a lista dos
 * arquivos e o editor. Cada arquivo é escrito na própria tela ou carregado de
 * um .md do computador, e tem uma prévia do Markdown. Desativar tira o arquivo
 * da lista da assistente sem apagá-lo.
 */

type Rascunho = { titulo: string; descricao: string; conteudo: string; ativo: boolean };
type Editor = { id: string | null; original: Rascunho; rascunho: Rascunho };

const VAZIO: Rascunho = { titulo: "", descricao: "", conteudo: "", ativo: true };
const numero = (n: number) => n.toLocaleString("pt-BR");
const mudou = (e: Editor) => JSON.stringify(e.original) !== JSON.stringify(e.rascunho);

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

function contagem(arquivos: ResumoDoConhecimento[]): string {
  const total = arquivos.length;
  const ativos = arquivos.filter((a) => a.ativo).length;
  const deArquivos = `${total} ${total === 1 ? "arquivo" : "arquivos"}`;
  if (ativos === total) return total === 1 ? `${deArquivos}, ativo` : `${deArquivos}, todos ativos`;
  if (ativos === 0) return total === 1 ? `${deArquivos}, inativo` : `${deArquivos}, nenhum ativo`;
  return `${deArquivos}, ${ativos} ${ativos === 1 ? "ativo" : "ativos"}`;
}

export function ConhecimentoPainel({ inicial }: { inicial: ResumoDoConhecimento[] }) {
  const [arquivos, setArquivos] = useState(() => ordenarPorTitulo(inicial));
  const [editor, setEditor] = useState<Editor | null>(null);
  const [aba, setAba] = useState<"escrever" | "previa">("escrever");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const editorRef = useRef<HTMLDivElement>(null);
  // Fechar a aba ou sair pela navegação com o texto ainda não salvo pergunta antes.
  useAvisoNaoSalvo(editor !== null && mudou(editor));

  // O editor abre no alto da página: leva a pessoa até ele.
  useEffect(() => {
    if (editor) editorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [editor?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const podeLargar = () => !editor || !mudou(editor) || confirm("Descartar as alterações que não foram salvas?");

  function limparMensagens() {
    setErro(null);
    setAviso(null);
  }

  function novo() {
    if (!podeLargar()) return;
    limparMensagens();
    setAba("escrever");
    setEditor({ id: null, original: VAZIO, rascunho: VAZIO });
  }

  async function editar(r: ResumoDoConhecimento) {
    if (editor?.id === r.id || !podeLargar()) return;
    limparMensagens();
    setOcupado(true);
    try {
      const { arquivo } = await pedir<{ arquivo: ArquivoDeConhecimento }>(`/api/admin/conhecimento/${r.id}`);
      const atual = { titulo: arquivo.titulo, descricao: arquivo.descricao, conteudo: arquivo.conteudo, ativo: arquivo.ativo };
      setAba("escrever");
      setEditor({ id: arquivo.id, original: atual, rascunho: atual });
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível abrir o arquivo.");
    } finally {
      setOcupado(false);
    }
  }

  function fechar() {
    if (!podeLargar()) return;
    setEditor(null);
    setErro(null);
  }

  const alterar = (campo: Partial<Rascunho>) => setEditor((e) => (e ? { ...e, rascunho: { ...e.rascunho, ...campo } } : e));

  async function carregar(arquivo: File) {
    setErro(null);
    if (arquivo.size > MAX_CARACTERES_CONHECIMENTO * 4) {
      setErro("O arquivo é grande demais para a base de conhecimento.");
      return;
    }
    const s = sugestaoDoArquivo(arquivo.name, await arquivo.text());
    // No arquivo novo, título e descrição vêm do arquivo; na edição, só o que estiver em branco.
    setEditor((e) =>
      e
        ? {
            ...e,
            rascunho: {
              ...e.rascunho,
              conteudo: s.conteudo,
              titulo: e.id && e.rascunho.titulo ? e.rascunho.titulo : s.titulo || e.rascunho.titulo,
              descricao: e.id && e.rascunho.descricao ? e.rascunho.descricao : s.descricao || e.rascunho.descricao,
            },
          }
        : e,
    );
  }

  async function salvar() {
    if (!editor) return;
    limparMensagens();
    setOcupado(true);
    try {
      const corpo = JSON.stringify(editor.rascunho);
      const { resumo } = editor.id
        ? await pedir<{ resumo: ResumoDoConhecimento }>(`/api/admin/conhecimento/${editor.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: corpo })
        : await pedir<{ resumo: ResumoDoConhecimento }>("/api/admin/conhecimento", { method: "POST", headers: { "Content-Type": "application/json" }, body: corpo });
      setArquivos((l) => ordenarPorTitulo([...l.filter((a) => a.id !== resumo.id), resumo]));
      setEditor(null);
      setAviso(editor.id ? "Arquivo salvo." : "Arquivo criado.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível salvar o arquivo.");
    } finally {
      setOcupado(false);
    }
  }

  async function alternarAtivo(r: ResumoDoConhecimento) {
    limparMensagens();
    setOcupado(true);
    try {
      const { resumo } = await pedir<{ resumo: ResumoDoConhecimento }>(`/api/admin/conhecimento/${r.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ativo: !r.ativo }),
      });
      setArquivos((l) => l.map((a) => (a.id === resumo.id ? resumo : a)));
      // O editor aberto no mesmo arquivo acompanha a mudança.
      setEditor((e) => (e?.id === r.id ? { ...e, original: { ...e.original, ativo: resumo.ativo }, rascunho: { ...e.rascunho, ativo: resumo.ativo } } : e));
      setAviso(resumo.ativo ? `“${resumo.titulo}” voltou para a assistente.` : `“${resumo.titulo}” foi desativado: a assistente deixa de consultá-lo.`);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível alterar o arquivo.");
    } finally {
      setOcupado(false);
    }
  }

  async function excluir(r: ResumoDoConhecimento) {
    if (!confirm(`Excluir o arquivo “${r.titulo}”? Ele é apagado de vez e a assistente deixa de consultá-lo.`)) return;
    limparMensagens();
    setOcupado(true);
    try {
      await pedir(`/api/admin/conhecimento/${r.id}`, { method: "DELETE" });
      setArquivos((l) => l.filter((a) => a.id !== r.id));
      if (editor?.id === r.id) setEditor(null);
      setAviso("Arquivo excluído.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível excluir o arquivo.");
    } finally {
      setOcupado(false);
    }
  }

  async function baixarArquivo(r: ResumoDoConhecimento) {
    limparMensagens();
    try {
      const { arquivo } = await pedir<{ arquivo: ArquivoDeConhecimento }>(`/api/admin/conhecimento/${r.id}`);
      baixar(arquivo.titulo, arquivo.conteudo);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível baixar o arquivo.");
    }
  }

  const tamanho = editor?.rascunho.conteudo.length ?? 0;
  const passou = tamanho > MAX_CARACTERES_CONHECIMENTO;

  return (
    <div className="space-y-6">
      {erro && <Alert tone="red">{erro}</Alert>}
      {aviso && <p className="text-sm text-slate-700 dark:text-slate-300" role="status">{aviso}</p>}

      {editor && (
        <div ref={editorRef} className="scroll-mt-4">
          <section className="section-card-destaque" aria-labelledby="conhecimento-editor-titulo">
            <h2 id="conhecimento-editor-titulo" className="section-title">{editor.id ? "Editar arquivo" : "Novo arquivo"}</h2>
            <form
              className="mt-4 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void salvar();
              }}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="field-label" htmlFor="conhecimento-titulo">Título</label>
                  <input
                    id="conhecimento-titulo"
                    className="field-input"
                    value={editor.rascunho.titulo}
                    onChange={(e) => alterar({ titulo: e.target.value })}
                    maxLength={MAX_TITULO_CONHECIMENTO}
                    required
                    placeholder="Ex.: Pedido de ligação nova na Equatorial"
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="conhecimento-arquivo">Carregar arquivo (opcional)</label>
                  <input
                    id="conhecimento-arquivo"
                    type="file"
                    accept={EXTENSOES_CONHECIMENTO.join(",")}
                    className="field-input"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void carregar(f);
                      e.target.value = "";
                    }}
                  />
                </div>
              </div>
              <div>
                <label className="field-label" htmlFor="conhecimento-descricao">Do que trata</label>
                <input
                  id="conhecimento-descricao"
                  className="field-input"
                  value={editor.rascunho.descricao}
                  onChange={(e) => alterar({ descricao: e.target.value })}
                  maxLength={MAX_DESCRICAO_CONHECIMENTO}
                  required
                  placeholder="Ex.: Documentos, prazos e passo a passo do protocolo de ligação nova na Equatorial Goiás"
                />
                <p className="hint mt-1">É por esta linha que a assistente decide quando abrir o arquivo.</p>
              </div>

              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="field-label !mb-0" id="conhecimento-conteudo-rotulo">Conteúdo (Markdown)</span>
                  <Segmented
                    value={aba}
                    onChange={setAba}
                    aria="Escrever ou ver a prévia"
                    options={[
                      { value: "escrever", label: "Escrever" },
                      { value: "previa", label: "Prévia" },
                    ]}
                  />
                </div>
                {aba === "escrever" ? (
                  <textarea
                    aria-labelledby="conhecimento-conteudo-rotulo"
                    // Altura, e não altura mínima: no celular o `.field-input` fixa o mínimo em 44px (toque).
                    className="field-input h-[60vh] resize-y font-mono text-sm leading-relaxed md:h-[28rem]"
                    value={editor.rascunho.conteudo}
                    onChange={(e) => alterar({ conteudo: e.target.value })}
                    spellCheck
                    placeholder={"# Título do assunto\n\nEscreva o procedimento, as regras ou as informações que a assistente deve usar."}
                  />
                ) : (
                  <div className="subcard h-[60vh] overflow-auto md:h-[28rem]">
                    <PreviaMarkdown texto={editor.rascunho.conteudo} />
                  </div>
                )}
                <p className={`hint mt-1 ${passou ? "!text-red-600 dark:!text-red-400" : ""}`}>
                  {numero(tamanho)} de {numero(MAX_CARACTERES_CONHECIMENTO)} caracteres. Quem usa a assistente pode ler este texto: não inclua dados pessoais.
                </p>
              </div>

              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={editor.rascunho.ativo} onChange={(e) => alterar({ ativo: e.target.checked })} />
                Ativo
              </label>

              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                <button type="button" className="btn-secondary" onClick={fechar} disabled={ocupado}>
                  Cancelar
                </button>
                <button type="submit" className="btn-primary" disabled={ocupado || passou}>
                  {ocupado ? "Salvando…" : editor.id ? "Salvar alterações" : "Criar arquivo"}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      <SectionCard
        title="Arquivos"
        subtitle={arquivos.length ? contagem(arquivos) : undefined}
        actions={
          <button type="button" className="btn-primary" onClick={novo} disabled={ocupado}>
            <Plus className="h-4 w-4" aria-hidden /> Novo arquivo
          </button>
        }
      >
        {arquivos.length === 0 ? (
          <p className="hint">Nenhum arquivo ainda.</p>
        ) : (
          <ul className="space-y-2">
            {arquivos.map((a) => (
              <li key={a.id} className={editor?.id === a.id ? "subcard-destaque !p-3" : "subcard !p-3"}>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex min-w-0 items-start gap-2.5">
                    <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 font-medium text-gta-navy dark:text-slate-100">
                        {a.titulo}
                        {!a.ativo && <Badge tone="slate">Inativo</Badge>}
                      </p>
                      <p className="text-sm text-slate-700 dark:text-slate-300">{a.descricao}</p>
                      <p className="hint">
                        {numero(a.caracteres)} caracteres · Atualizado em {new Date(a.atualizadoEm).toLocaleDateString("pt-BR")}
                        {a.atualizadoPorNome ? ` por ${a.atualizadoPorNome}` : ""}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      className="icon-btn icon-btn-neutro"
                      onClick={() => void editar(a)}
                      disabled={ocupado}
                      aria-label={`Editar o arquivo: ${a.titulo}`}
                      title="Editar"
                    >
                      <Pencil className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-neutro"
                      onClick={() => void baixarArquivo(a)}
                      aria-label={`Baixar o arquivo: ${a.titulo}`}
                      title="Baixar o .md"
                    >
                      <Download className="h-4 w-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-neutro"
                      onClick={() => void alternarAtivo(a)}
                      disabled={ocupado}
                      aria-label={a.ativo ? `Desativar o arquivo: ${a.titulo}` : `Ativar o arquivo: ${a.titulo}`}
                      title={a.ativo ? "Desativar" : "Ativar"}
                    >
                      {a.ativo ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => void excluir(a)}
                      disabled={ocupado}
                      aria-label={`Excluir o arquivo: ${a.titulo}`}
                      title="Excluir"
                    >
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}
