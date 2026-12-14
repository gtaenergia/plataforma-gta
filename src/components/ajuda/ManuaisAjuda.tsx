"use client";

import { useRef, useState } from "react";
import { Download, FileText, Pencil, X } from "lucide-react";
import { Alert, SectionCard } from "@/components/ui";
import { TAMANHO_MAXIMO_MANUAL, tamanhoLegivel, type Manual } from "@/lib/ajuda/manuais";

/**
 * Os manuais da plataforma, para baixar. Qualquer pessoa baixa; o administrador
 * envia um manual novo, corrige o título e a descrição, troca o arquivo pela
 * versão atualizada e exclui.
 *
 * O botão "Baixar" é um link comum para a rota do arquivo (que exige sessão):
 * funciona sem depender de script e o navegador cuida do download.
 */
export function ManuaisAjuda({ inicial, podeEditar }: { inicial: Manual[]; podeEditar: boolean }) {
  const [manuais, setManuais] = useState(inicial);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [editando, setEditando] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const ordenar = (lista: Manual[]) => [...lista].sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));

  /** Envia o formulário (novo manual ou edição) e devolve o manual gravado, ou null com o erro já na tela. */
  async function enviar(url: string, metodo: "POST" | "PATCH", form: FormData): Promise<Manual | null> {
    const arquivo = form.get("arquivo");
    if (arquivo instanceof File && arquivo.size > TAMANHO_MAXIMO_MANUAL) {
      setErro(`O arquivo passa do limite de ${TAMANHO_MAXIMO_MANUAL / (1024 * 1024)} MB.`);
      return null;
    }
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(url, { method: metodo, body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErro(data.error ?? "Não foi possível gravar o manual.");
        return null;
      }
      return data.manual as Manual;
    } catch {
      setErro("Sem conexão com o servidor. O manual não foi gravado.");
      return null;
    } finally {
      setOcupado(false);
    }
  }

  async function excluir(m: Manual) {
    if (!confirm(`Excluir o manual “${m.titulo}”? Ele deixa de aparecer para todos.`)) return;
    setOcupado(true);
    setErro(null);
    setAviso(null);
    try {
      const res = await fetch(`/api/ajuda/manuais/${m.id}`, { method: "DELETE" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Não foi possível excluir o manual.");
      setManuais((l) => l.filter((x) => x.id !== m.id));
      setAviso("Manual excluído.");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível excluir o manual.");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <SectionCard title="Manuais" subtitle="Tutoriais em PDF, com o passo a passo e as telas de cada parte da plataforma.">
      {erro && <Alert tone="red" className="mb-3">{erro}</Alert>}
      <p className="text-sm text-slate-700 dark:text-slate-300" role="status" aria-live="polite">{aviso}</p>

      {manuais.length === 0 ? (
        <p className="hint">
          {podeEditar ? "Nenhum manual enviado ainda. Use o formulário abaixo para enviar o primeiro." : "Nenhum manual disponível ainda."}
        </p>
      ) : (
        <ul className="space-y-2">
          {manuais.map((m) => (
            <li key={m.id} className="subcard !p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-start gap-2.5">
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" aria-hidden />
                  <div className="min-w-0">
                    <p className="font-medium text-gta-navy dark:text-slate-100">{m.titulo}</p>
                    {m.descricao && <p className="text-sm text-slate-700 dark:text-slate-300">{m.descricao}</p>}
                    <p className="hint">
                      PDF · {tamanhoLegivel(m.tamanho)} · Atualizado em {new Date(m.atualizadoEm).toLocaleDateString("pt-BR")}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <a
                    href={`/api/ajuda/manuais/${m.id}/arquivo`}
                    download={m.nomeArquivo}
                    className="btn-secondary !py-1.5 text-xs"
                    aria-label={`Baixar o manual: ${m.titulo}`}
                  >
                    <Download className="h-4 w-4" aria-hidden /> Baixar
                  </a>
                  {podeEditar && (
                    <>
                      <button
                        type="button"
                        className="icon-btn icon-btn-neutro"
                        onClick={() => { setErro(null); setEditando(editando === m.id ? null : m.id); }}
                        aria-expanded={editando === m.id}
                        aria-label={`Editar o manual: ${m.titulo}`}
                        title="Editar o manual"
                      >
                        <Pencil className="h-4 w-4" aria-hidden />
                      </button>
                      <button type="button" className="icon-btn" onClick={() => excluir(m)} disabled={ocupado} aria-label={`Excluir o manual: ${m.titulo}`} title="Excluir o manual">
                        <X className="h-4 w-4" aria-hidden />
                      </button>
                    </>
                  )}
                </div>
              </div>
              {podeEditar && editando === m.id && (
                <FormularioManual
                  key={m.atualizadoEm}
                  idBase={`manual-${m.id}`}
                  manual={m}
                  ocupado={ocupado}
                  onFechar={() => setEditando(null)}
                  onEnviar={async (form) => {
                    const gravado = await enviar(`/api/ajuda/manuais/${m.id}`, "PATCH", form);
                    if (!gravado) return false;
                    setManuais((l) => ordenar(l.map((x) => (x.id === gravado.id ? gravado : x))));
                    setEditando(null);
                    setAviso("Manual atualizado.");
                    return true;
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}

      {podeEditar && (
        <div className="mt-5 border-t border-slate-200 pt-4 dark:border-slate-700">
          <h3 className="text-sm font-semibold text-gta-navy dark:text-slate-100">Enviar manual</h3>
          <p className="mt-0.5 hint">Só administradores enviam. O arquivo fica guardado na plataforma e só é baixado por quem está logado.</p>
          <FormularioManual
            idBase="manual-novo"
            ocupado={ocupado}
            onEnviar={async (form) => {
              const gravado = await enviar("/api/ajuda/manuais", "POST", form);
              if (!gravado) return false;
              setManuais((l) => ordenar([...l, gravado]));
              setAviso("Manual enviado.");
              return true;
            }}
          />
        </div>
      )}
    </SectionCard>
  );
}

/** Título, descrição e o PDF. Na edição, o arquivo é opcional: vazio = mantém o atual. */
function FormularioManual({
  idBase, manual, ocupado, onEnviar, onFechar,
}: {
  idBase: string;
  manual?: Manual;
  ocupado: boolean;
  /** true = gravou (o formulário de envio se limpa). */
  onEnviar: (form: FormData) => Promise<boolean>;
  onFechar?: () => void;
}) {
  const ref = useRef<HTMLFormElement>(null);
  return (
    <form
      ref={ref}
      className={manual ? "subcard-destaque mt-3 space-y-3" : "mt-3 space-y-3"}
      onSubmit={async (e) => {
        e.preventDefault();
        if ((await onEnviar(new FormData(e.currentTarget))) && !manual) ref.current?.reset();
      }}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className="field-label" htmlFor={`${idBase}-titulo`}>Título</label>
          <input id={`${idBase}-titulo`} name="titulo" className="field-input" defaultValue={manual?.titulo ?? ""} maxLength={120} required placeholder="Ex.: Tutorial do Expediente" />
        </div>
        <div>
          <label className="field-label" htmlFor={`${idBase}-arquivo`}>{manual ? "Substituir o arquivo (opcional)" : "Arquivo PDF"}</label>
          <input id={`${idBase}-arquivo`} name="arquivo" type="file" accept="application/pdf,.pdf" className="field-input" required={!manual} />
        </div>
        <div className="sm:col-span-2">
          <label className="field-label" htmlFor={`${idBase}-descricao`}>Descrição (opcional)</label>
          <input id={`${idBase}-descricao`} name="descricao" className="field-input" defaultValue={manual?.descricao ?? ""} maxLength={300} placeholder="Uma linha sobre o que o manual explica" />
        </div>
      </div>
      <p className="hint">Somente PDF, com até {TAMANHO_MAXIMO_MANUAL / (1024 * 1024)} MB.{manual ? " Sem arquivo novo, o atual é mantido." : ""}</p>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onFechar && <button type="button" className="btn-secondary" onClick={onFechar} disabled={ocupado}>Fechar</button>}
        <button type="submit" className="btn-primary" disabled={ocupado}>
          {ocupado ? "Enviando…" : manual ? "Gravar alterações" : "Enviar manual"}
        </button>
      </div>
    </form>
  );
}
