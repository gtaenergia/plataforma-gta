"use client";

import { useRef, useState } from "react";
import { Download, FileText, Pencil, X } from "lucide-react";
import { Alert, SectionCard } from "@/components/ui";
import { tamanhoLegivel } from "@/lib/ajuda/manuais";
import { EXTENSOES_ACEITAS, TAMANHO_MAXIMO_DOCUMENTO, TIPOS_ACEITOS_LEGIVEL, extensaoDe, type Documento } from "@/lib/documentos/arquivos";

/**
 * Os modelos e documentos internos, para baixar. Qualquer pessoa envia um
 * documento novo, corrige o título e a descrição e troca o arquivo pela versão
 * atualizada; só o administrador exclui.
 *
 * O botão "Baixar" é um link comum para a rota do arquivo (que exige sessão).
 */
export function DocumentosLista({ inicial, podeExcluir }: { inicial: Documento[]; podeExcluir: boolean }) {
  const [documentos, setDocumentos] = useState(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [editando, setEditando] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const ordenar = (lista: Documento[]) => [...lista].sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));

  /** Envia o formulário (documento novo ou edição) e devolve o gravado, ou null com o erro já na tela. */
  async function enviar(url: string, metodo: "POST" | "PATCH", form: FormData): Promise<Documento | null> {
    const arquivo = form.get("arquivo");
    if (arquivo instanceof File && arquivo.size > TAMANHO_MAXIMO_DOCUMENTO) {
      setErro(`O arquivo passa do limite de ${TAMANHO_MAXIMO_DOCUMENTO / (1024 * 1024)} MB.`);
      return null;
    }
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(url, { method: metodo, body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível gravar o documento.");
        return null;
      }
      return data.documento as Documento;
    } catch {
      setErro("Sem conexão com o servidor. O documento não foi gravado.");
      return null;
    } finally {
      setOcupado(false);
    }
  }

  async function excluir(d: Documento) {
    if (!confirm(`Excluir o documento “${d.titulo}”? Ele deixa de aparecer para todos.`)) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(`/api/documentos/${d.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível excluir o documento.");
      setDocumentos((l) => l.filter((x) => x.id !== d.id));
      setAviso("Documento excluído.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível excluir o documento.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <SectionCard title="Modelos e documentos" subtitle="Procuração, carimbo e outros documentos internos da GTA.">
      {erro && <Alert tone="red" className="mb-3">{erro}</Alert>}
      <p className="text-sm text-slate-700 dark:text-slate-300" role="status" aria-live="polite">{aviso}</p>

      {documentos.length === 0 ? (
        <p className="hint">Nenhum documento enviado ainda. Use o formulário abaixo para enviar o primeiro.</p>
      ) : (
        <ul className="space-y-2">
          {documentos.map((d) => (
            <li key={d.id} className="subcard !p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-2.5">
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                  <div className="min-w-0">
                    <p className="font-medium text-gta-navy dark:text-slate-100">{d.titulo}</p>
                    {d.descricao && <p className="text-sm text-slate-700 dark:text-slate-300">{d.descricao}</p>}
                    <p className="hint">
                      {extensaoDe(d.nomeArquivo).toUpperCase()} · {tamanhoLegivel(d.tamanho)} · Atualizado em{" "}
                      {new Date(d.atualizadoEm).toLocaleDateString("pt-BR")}
                      {d.enviadoPorNome ? ` por ${d.enviadoPorNome}` : ""}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={`/api/documentos/${d.id}/arquivo`}
                    download={d.nomeArquivo}
                    className="btn-secondary !py-1.5 text-xs"
                    aria-label={`Baixar o documento: ${d.titulo}`}
                  >
                    <Download className="h-4 w-4" aria-hidden /> Baixar
                  </a>
                  <button
                    type="button"
                    className="icon-btn icon-btn-neutro"
                    onClick={() => { setErro(null); setEditando(editando === d.id ? null : d.id); }}
                    aria-expanded={editando === d.id}
                    aria-label={`Editar o documento: ${d.titulo}`}
                    title="Editar ou trocar o arquivo"
                  >
                    <Pencil className="h-4 w-4" aria-hidden />
                  </button>
                  {podeExcluir && (
                    <button type="button" className="icon-btn" onClick={() => excluir(d)} disabled={ocupado} aria-label={`Excluir o documento: ${d.titulo}`} title="Excluir o documento">
                      <X className="h-4 w-4" aria-hidden />
                    </button>
                  )}
                </div>
              </div>
              {editando === d.id && (
                <FormularioDocumento
                  key={d.atualizadoEm}
                  idBase={`documento-${d.id}`}
                  documento={d}
                  ocupado={ocupado}
                  onFechar={() => setEditando(null)}
                  onEnviar={async (form) => {
                    const gravado = await enviar(`/api/documentos/${d.id}`, "PATCH", form);
                    if (!gravado) return false;
                    setDocumentos((l) => ordenar(l.map((x) => (x.id === gravado.id ? gravado : x))));
                    setEditando(null);
                    setAviso("Documento atualizado.");
                    return true;
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-700">
        <h3 className="text-sm font-semibold text-gta-navy dark:text-slate-100">Enviar documento</h3>
        <FormularioDocumento
          idBase="documento-novo"
          ocupado={ocupado}
          onEnviar={async (form) => {
            const gravado = await enviar("/api/documentos", "POST", form);
            if (!gravado) return false;
            setDocumentos((l) => ordenar([...l, gravado]));
            setAviso("Documento enviado.");
            return true;
          }}
        />
      </div>
    </SectionCard>
  );
}

/** Título, descrição e o arquivo. Na edição, o arquivo é opcional: vazio = mantém o atual. */
function FormularioDocumento({
  idBase, documento, ocupado, onEnviar, onFechar,
}: {
  idBase: string;
  documento?: Documento;
  ocupado: boolean;
  /** true = gravou (o formulário de envio se limpa). */
  onEnviar: (form: FormData) => Promise<boolean>;
  onFechar?: () => void;
}) {
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={ref}
      className={documento ? "subcard-destaque mt-3 space-y-3" : "mt-3 space-y-3"}
      onSubmit={async (e) => {
        e.preventDefault();
        if ((await onEnviar(new FormData(e.currentTarget))) && !documento) ref.current?.reset();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor={`${idBase}-titulo`}>Título</label>
          <input id={`${idBase}-titulo`} name="titulo" className="field-input" defaultValue={documento?.titulo ?? ""} maxLength={120} required placeholder="Ex.: Modelo de procuração" />
        </div>
        <div>
          <label className="field-label" htmlFor={`${idBase}-arquivo`}>{documento ? "Substituir o arquivo (opcional)" : "Arquivo"}</label>
          <input id={`${idBase}-arquivo`} name="arquivo" type="file" accept={EXTENSOES_ACEITAS.join(",")} className="field-input" required={!documento} />
        </div>
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor={`${idBase}-descricao`}>Descrição (opcional)</label>
          <input id={`${idBase}-descricao`} name="descricao" className="field-input" defaultValue={documento?.descricao ?? ""} maxLength={300} placeholder="Ex.: Procuração para protocolo na Equatorial" />
        </div>
      </div>
      <p className="hint">
        {TIPOS_ACEITOS_LEGIVEL}, com até {TAMANHO_MAXIMO_DOCUMENTO / (1024 * 1024)} MB.{documento ? " Sem arquivo novo, o atual é mantido." : ""}
      </p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onFechar && <button type="button" className="btn-secondary" onClick={onFechar} disabled={ocupado}>Fechar</button>}
        <button type="submit" className="btn-primary" disabled={ocupado}>
          {ocupado ? "Enviando…" : documento ? "Gravar alterações" : "Enviar documento"}
        </button>
      </div>
    </form>
  );
}
