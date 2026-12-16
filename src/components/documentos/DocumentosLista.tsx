"use client";

import { useMemo, useRef, useState } from "react";
import { Download, FileText, Pencil, Search, X } from "lucide-react";
import { Alert, SectionCard } from "@/components/ui";
import { tamanhoLegivel } from "@/lib/ajuda/manuais";
import {
  EXTENSOES_ACEITAS,
  TAMANHO_MAXIMO_DOCUMENTO,
  TIPOS_ACEITOS_LEGIVEL,
  categoriasDe,
  extensaoDe,
  filtrarDocumentos,
  type Documento,
} from "@/lib/documentos/arquivos";

/**
 * Os modelos e documentos internos, separados por categoria e com pesquisa
 * pelo nome. Qualquer pessoa envia um documento, escolhe uma categoria que já
 * existe ou digita uma nova, corrige os dados e troca o arquivo pela versão
 * atualizada; só o administrador exclui.
 *
 * O botão "Baixar" é um link comum para a rota do arquivo (que exige sessão).
 */

const SEM_CATEGORIA = "Sem categoria";
/** As sugestões do campo de categoria: as que já existem. */
const ID_SUGESTOES = "documentos-categorias";

const ordenar = (lista: Documento[]) => [...lista].sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));

export function DocumentosLista({ inicial, podeExcluir }: { inicial: Documento[]; podeExcluir: boolean }) {
  const [documentos, setDocumentos] = useState(() => ordenar(inicial));
  const [termo, setTermo] = useState("");
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [editando, setEditando] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  /** O cartão onde a última mensagem aparece: perto de onde a pessoa agiu. */
  const [onde, setOnde] = useState<"lista" | "envio">("lista");

  const categorias = useMemo(() => categoriasDe(documentos), [documentos]);
  /** Os grupos da tela, já filtrados pela pesquisa: as categorias em ordem e, no fim, os sem categoria. */
  const grupos = useMemo(() => {
    const achados = filtrarDocumentos(documentos, termo);
    return [...categorias, ""]
      .map((c) => ({ categoria: c, itens: achados.filter((d) => d.categoria === c) }))
      .filter((g) => g.itens.length > 0);
  }, [documentos, categorias, termo]);

  /** Envia o formulário (documento novo ou edição) e devolve o gravado, ou null com o erro já na tela. */
  async function enviar(url: string, metodo: "POST" | "PATCH", form: FormData): Promise<Documento | null> {
    const arquivo = form.get("arquivo");
    if (arquivo instanceof File && arquivo.size > TAMANHO_MAXIMO_DOCUMENTO) {
      setOnde(metodo === "POST" ? "envio" : "lista");
      setErro(`O arquivo passa do limite de ${TAMANHO_MAXIMO_DOCUMENTO / (1024 * 1024)} MB.`);
      return null;
    }
    setOnde(metodo === "POST" ? "envio" : "lista");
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
    setOnde("lista");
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
    <>
      <datalist id={ID_SUGESTOES}>
        {categorias.map((c) => <option key={c} value={c} />)}
      </datalist>

      <SectionCard>
        {onde === "lista" && <Mensagens erro={erro} aviso={aviso} />}

        {documentos.length === 0 ? (
          <p className="hint">Nenhum documento enviado ainda. Use o formulário abaixo para enviar o primeiro.</p>
        ) : (
          <>
            <label className="sr-only" htmlFor="documentos-pesquisa">Pesquisar documento pelo nome</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
              <input
                id="documentos-pesquisa"
                type="search"
                className="field-input !pl-9"
                value={termo}
                onChange={(e) => setTermo(e.target.value)}
                placeholder="Pesquisar pelo nome do documento"
                autoComplete="off"
              />
            </div>

            {grupos.length === 0 ? (
              <p className="hint mt-4">Nenhum documento encontrado com “{termo.trim()}”.</p>
            ) : (
              <div className="mt-4 space-y-5">
                {grupos.map((g) => (
                  <section key={g.categoria || SEM_CATEGORIA} aria-label={g.categoria || SEM_CATEGORIA}>
                    <h3 className="mb-2 text-sm font-semibold text-gta-navy dark:text-slate-100">
                      {g.categoria || SEM_CATEGORIA} <span className="font-normal text-slate-500 dark:text-slate-400">({g.itens.length})</span>
                    </h3>
                    <ul className="space-y-2">
                      {g.itens.map((d) => (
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
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </SectionCard>

      <SectionCard title="Enviar documento">
        {onde === "envio" && <Mensagens erro={erro} aviso={aviso} />}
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
      </SectionCard>
    </>
  );
}

function Mensagens({ erro, aviso }: { erro: string | null; aviso: string | null }) {
  return (
    <>
      {erro && <Alert tone="red" className="mb-3">{erro}</Alert>}
      {aviso && <p className="mb-3 text-sm text-slate-700 dark:text-slate-300" role="status">{aviso}</p>}
    </>
  );
}

/** Título, categoria, descrição e o arquivo. Na edição, o arquivo é opcional: vazio = mantém o atual. */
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
      className={documento ? "subcard-destaque mt-3 space-y-3" : "space-y-3"}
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
          <label className="field-label" htmlFor={`${idBase}-categoria`}>Categoria</label>
          <input
            id={`${idBase}-categoria`}
            name="categoria"
            className="field-input"
            list={ID_SUGESTOES}
            defaultValue={documento?.categoria ?? ""}
            maxLength={60}
            autoComplete="off"
            placeholder="Escolha uma ou digite uma nova"
          />
        </div>
        <div>
          <label className="field-label" htmlFor={`${idBase}-arquivo`}>{documento ? "Substituir o arquivo (opcional)" : "Arquivo"}</label>
          <input id={`${idBase}-arquivo`} name="arquivo" type="file" accept={EXTENSOES_ACEITAS.join(",")} className="field-input" required={!documento} />
        </div>
        <div>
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
