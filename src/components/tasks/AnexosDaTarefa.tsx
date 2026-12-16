"use client";

import { useRef, useState } from "react";
import { Download, FileText, Paperclip, Trash2 } from "lucide-react";
import { Alert, SectionCard } from "@/components/ui";
import {
  EXTENSOES_ACEITAS,
  MAX_ANEXOS_POR_TAREFA,
  TAMANHO_MAXIMO_ANEXO,
  ehImagem,
  podeExcluirAnexo,
  tamanhoLegivel,
  type AnexoTarefa,
} from "@/lib/tasks/anexos";
import { enviarAnexo } from "./anexos-cliente";

const dataCurta = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * Os arquivos da tarefa: plantas, fotos de campo, ART, laudos. As fotos
 * aparecem em miniatura; o resto, em lista. Anexar: botão ou arrastar para o
 * quadro. Excluir: quem enviou ou um administrador.
 */
export function AnexosDaTarefa({
  tarefaId,
  inicial,
  meEmail,
  admin,
  nomeDe,
}: {
  tarefaId: string;
  inicial: AnexoTarefa[];
  meEmail: string;
  admin: boolean;
  nomeDe: (email: string) => string;
}) {
  const [anexos, setAnexos] = useState(inicial);
  const [enviando, setEnviando] = useState<{ atual: number; total: number } | null>(null);
  const [erros, setErros] = useState<string[]>([]);
  const [arrastando, setArrastando] = useState(false);
  const campo = useRef<HTMLInputElement>(null);

  async function enviar(lista: File[]) {
    if (!lista.length || enviando) return;
    const cabem = Math.max(0, MAX_ANEXOS_POR_TAREFA - anexos.length);
    const falhas: string[] = [];
    if (lista.length > cabem) {
      falhas.push(`A tarefa aceita até ${MAX_ANEXOS_POR_TAREFA} anexos: ${lista.length - cabem} arquivo(s) não foram enviados.`);
    }
    const aEnviar = lista.slice(0, cabem);
    setErros([]);
    for (let i = 0; i < aEnviar.length; i++) {
      setEnviando({ atual: i + 1, total: aEnviar.length });
      const r = await enviarAnexo(tarefaId, aEnviar[i]);
      if ("anexo" in r) setAnexos((a) => [...a, r.anexo]);
      else falhas.push(r.erro);
    }
    setEnviando(null);
    setErros(falhas);
  }

  async function excluir(a: AnexoTarefa) {
    if (!window.confirm(`Excluir o anexo “${a.nome}”? O arquivo não poderá ser recuperado.`)) return;
    setErros([]);
    const res = await fetch(`/api/tarefas/${tarefaId}/anexos/${a.id}`, { method: "DELETE" });
    if (res.ok) {
      setAnexos((lista) => lista.filter((x) => x.id !== a.id));
      return;
    }
    const data = await res.json().catch(() => ({}));
    setErros([data.error ?? "Não foi possível excluir o anexo."]);
  }

  const url = (a: AnexoTarefa) => `/api/tarefas/${tarefaId}/anexos/${a.id}`;
  const fotos = anexos.filter((a) => ehImagem(a.nome));
  const arquivos = anexos.filter((a) => !ehImagem(a.nome));
  const quem = { email: meEmail, admin };
  const autoria = (a: AnexoTarefa) => `${tamanhoLegivel(a.tamanho)} · ${nomeDe(a.enviadoPor) || a.enviadoPorNome} · ${dataCurta(a.enviadoEm)}`;

  return (
    <div
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setArrastando(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setArrastando(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setArrastando(false);
        enviar([...e.dataTransfer.files]);
      }}
      className={arrastando ? "rounded-xl ring-2 ring-gta-indigo ring-offset-2 dark:ring-offset-slate-900" : ""}
    >
      <SectionCard
        title={`Anexos (${anexos.length})`}
        actions={
          <>
            <input
              ref={campo}
              type="file"
              multiple
              accept={EXTENSOES_ACEITAS.join(",")}
              className="hidden"
              aria-label="Escolher arquivos para anexar"
              onChange={(e) => {
                const lista = e.target.files ? [...e.target.files] : [];
                e.target.value = "";
                enviar(lista);
              }}
            />
            <button
              type="button"
              className="btn-secondary gap-1.5"
              disabled={!!enviando || anexos.length >= MAX_ANEXOS_POR_TAREFA}
              onClick={() => campo.current?.click()}
            >
              <Paperclip className="h-4 w-4" aria-hidden />
              {enviando ? `Enviando ${enviando.atual} de ${enviando.total}…` : "Anexar arquivo"}
            </button>
          </>
        }
      >
        {erros.length > 0 && (
          <Alert tone="red" className="mb-3">
            {erros.length === 1 ? (
              erros[0]
            ) : (
              <ul className="list-disc pl-4">
                {erros.map((e, i) => (
                  <li key={i}>{e}</li>
                ))}
              </ul>
            )}
          </Alert>
        )}

        {anexos.length === 0 ? (
          <p className="hint">Nenhum anexo.</p>
        ) : (
          <div className="space-y-4">
            {fotos.length > 0 && (
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {fotos.map((a) => (
                  <li key={a.id} className="subcard !p-2">
                    <a href={url(a)} target="_blank" rel="noopener" className="block" title={`Abrir ${a.nome}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element -- arquivo atrás da sessão, servido pela rota própria */}
                      <img src={url(a)} alt={a.nome} loading="lazy" className="h-28 w-full rounded object-cover sm:h-32" />
                    </a>
                    <div className="mt-1.5 flex items-start justify-between gap-1">
                      <div className="min-w-0">
                        <p className="truncate text-xs font-medium text-gta-navy dark:text-slate-100" title={a.nome}>{a.nome}</p>
                        <p className="truncate text-[11px] text-slate-500 dark:text-slate-400" title={autoria(a)}>{autoria(a)}</p>
                      </div>
                      <div className="flex shrink-0">
                        <a href={`${url(a)}?baixar=1`} className="icon-btn" aria-label={`Baixar ${a.nome}`} title="Baixar">
                          <Download className="h-4 w-4" aria-hidden />
                        </a>
                        {podeExcluirAnexo(a, quem) && (
                          <button type="button" className="icon-btn" aria-label={`Excluir ${a.nome}`} title="Excluir" onClick={() => excluir(a)}>
                            <Trash2 className="h-4 w-4" aria-hidden />
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {arquivos.length > 0 && (
              <ul className="divide-y divide-slate-100 dark:divide-slate-700">
                {arquivos.map((a) => (
                  <li key={a.id} className="flex items-center gap-3 py-2">
                    <FileText className="h-5 w-5 shrink-0 text-slate-400" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <a
                        href={url(a)}
                        target="_blank"
                        rel="noopener"
                        className="block truncate text-sm font-medium text-gta-navy hover:text-gta-indigo dark:text-slate-100"
                        title={a.nome}
                      >
                        {a.nome}
                      </a>
                      <p className="truncate text-xs text-slate-500 dark:text-slate-400">{autoria(a)}</p>
                    </div>
                    <a href={`${url(a)}?baixar=1`} className="icon-btn" aria-label={`Baixar ${a.nome}`} title="Baixar">
                      <Download className="h-4 w-4" aria-hidden />
                    </a>
                    {podeExcluirAnexo(a, quem) && (
                      <button type="button" className="icon-btn" aria-label={`Excluir ${a.nome}`} title="Excluir" onClick={() => excluir(a)}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <p className="mt-3 hint">
          PDF, Word, Excel, DWG, fotos e outros, até {TAMANHO_MAXIMO_ANEXO / (1024 * 1024)} MB cada.
          <span className="hidden md:inline"> Também dá para arrastar os arquivos para este quadro.</span>
        </p>
      </SectionCard>
    </div>
  );
}
