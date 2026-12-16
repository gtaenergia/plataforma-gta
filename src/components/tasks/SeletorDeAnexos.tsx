"use client";

import { useRef } from "react";
import { Paperclip, X } from "lucide-react";
import { EXTENSOES_ACEITAS, MAX_ANEXOS_POR_TAREFA, TAMANHO_MAXIMO_ANEXO, tamanhoLegivel } from "@/lib/tasks/anexos";

const extensaoAceita = (nome: string) => EXTENSOES_ACEITAS.some((e) => nome.toLowerCase().endsWith(e));

/**
 * Os arquivos escolhidos na criação da tarefa. Ficam só no navegador até a
 * tarefa existir; o envio de verdade é o mesmo da tarefa aberta.
 */
export function SeletorDeAnexos({
  arquivos,
  onChange,
  onRecusa,
  desabilitado,
}: {
  arquivos: File[];
  onChange: (arquivos: File[]) => void;
  /** Arquivos de tipo não aceito, recusados já na escolha. */
  onRecusa: (mensagem: string | null) => void;
  desabilitado?: boolean;
}) {
  const campo = useRef<HTMLInputElement>(null);

  function escolher(lista: File[]) {
    const aceitos = lista.filter((f) => extensaoAceita(f.name));
    const recusados = lista.filter((f) => !extensaoAceita(f.name)).map((f) => f.name);
    const juntos = [...arquivos, ...aceitos].slice(0, MAX_ANEXOS_POR_TAREFA);
    onChange(juntos);
    onRecusa(recusados.length ? `Tipo de arquivo não aceito: ${recusados.join(", ")}.` : null);
  }

  return (
    <div>
      <span className="field-label">Anexos</span>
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
          escolher(lista);
        }}
      />
      {arquivos.length > 0 && (
        <ul className="mb-2 divide-y divide-slate-100 rounded-md border border-slate-200 dark:divide-slate-700 dark:border-slate-700">
          {arquivos.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2 px-3 py-1.5 text-sm">
              <Paperclip className="h-4 w-4 shrink-0 text-slate-400" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-slate-700 dark:text-slate-200" title={f.name}>{f.name}</span>
              <span className="shrink-0 text-xs text-slate-500 dark:text-slate-400">{tamanhoLegivel(f.size)}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label={`Tirar ${f.name}`}
                title="Tirar"
                disabled={desabilitado}
                onClick={() => onChange(arquivos.filter((_, j) => j !== i))}
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="btn-secondary gap-1.5" disabled={desabilitado} onClick={() => campo.current?.click()}>
        <Paperclip className="h-4 w-4" aria-hidden />
        {arquivos.length ? "Escolher mais arquivos" : "Escolher arquivos"}
      </button>
      <p className="mt-1 hint">Plantas, fotos, ART, laudos. Até {TAMANHO_MAXIMO_ANEXO / (1024 * 1024)} MB cada; fotos grandes são reduzidas no envio.</p>
    </div>
  );
}
