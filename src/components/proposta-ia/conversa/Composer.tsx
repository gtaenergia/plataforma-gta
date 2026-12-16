"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, FileText, Plus, Square, X } from "lucide-react";
import { MAX_ANEXOS_POR_MENSAGEM, MAX_CARACTERES_MENSAGEM } from "@/lib/proposta-ia/conversa/tipos";
import { tamanho } from "./envio";

/**
 * A caixa de texto da conversa, no desenho da tela inicial do Claude: o texto
 * em cima; embaixo, o "+" para anexar arquivos à esquerda e o botão de enviar
 * à direita (que vira Parar enquanto a resposta chega).
 *
 * Os arquivos escolhidos ficam aqui até o envio: quem usa a caixa decide como
 * mandá-los (na tela inicial, a conversa ainda nem existe).
 */
export function Composer({
  placeholder,
  aoEnviar,
  respondendo = false,
  aoParar,
  bloqueado,
  autoFocus = false,
  grande = false,
}: {
  placeholder: string;
  /** Devolve false se o envio não aconteceu (o texto e os arquivos ficam na caixa). */
  /** `aceito` limpa a caixa assim que o envio é aceito, sem esperar a resposta inteira. */
  aoEnviar: (texto: string, arquivos: File[], aceito: () => void) => Promise<boolean> | boolean;
  respondendo?: boolean;
  aoParar?: () => void;
  /** Motivo de não poder enviar agora (outra pessoa conversando, arquivos subindo). */
  bloqueado?: string | null;
  autoFocus?: boolean;
  /** A caixa maior da tela inicial. */
  grande?: boolean;
}) {
  const [texto, setTexto] = useState("");
  const [arquivos, setArquivos] = useState<File[]>([]);
  const [enviando, setEnviando] = useState(false);
  const campo = useRef<HTMLTextAreaElement>(null);
  const seletor = useRef<HTMLInputElement>(null);

  // O campo cresce com o texto, até um teto; depois rola.
  useEffect(() => {
    const el = campo.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, grande ? 320 : 240)}px`;
  }, [texto, grande]);

  const pode = !respondendo && !enviando && !bloqueado && (texto.trim().length > 0 || arquivos.length > 0);

  async function enviar() {
    if (!pode) return;
    setEnviando(true);
    try {
      let limpo = false;
      const limpar = () => {
        if (limpo) return;
        limpo = true;
        setTexto("");
        setArquivos([]);
      };
      const ok = await aoEnviar(texto.trim(), arquivos, limpar);
      if (ok !== false) limpar();
    } finally {
      setEnviando(false);
      campo.current?.focus();
    }
  }

  return (
    <div className="rounded-2xl border border-slate-300 bg-white shadow-sm focus-within:border-gta-indigo dark:border-slate-600 dark:bg-slate-800 dark:focus-within:border-indigo-400">
      <textarea
        ref={campo}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        onKeyDown={(e) => {
          // Enter envia; Shift+Enter quebra a linha; o Enter de uma composição de acento é do teclado.
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            enviar();
          }
        }}
        autoFocus={autoFocus}
        maxLength={MAX_CARACTERES_MENSAGEM}
        rows={grande ? 3 : 2}
        placeholder={placeholder}
        aria-label="Mensagem"
        className="block w-full resize-none rounded-t-2xl border-0 bg-transparent px-4 pt-4 text-base text-slate-900 placeholder:text-slate-500 focus:outline-none focus:ring-0 dark:text-slate-100 dark:placeholder:text-slate-400"
      />
      {arquivos.length > 0 && (
        <ul className="flex flex-wrap gap-2 px-3 pt-2">
          {arquivos.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex max-w-full items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 py-1 pl-2 pr-1 text-xs text-slate-700 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-200">
              <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
              <span className="max-w-[12rem] truncate" title={f.name}>{f.name}</span>
              <span className="shrink-0 text-slate-500 dark:text-slate-400">{tamanho(f.size)}</span>
              <button type="button" className="icon-btn !h-6 !w-6" aria-label={`Tirar ${f.name}`} onClick={() => setArquivos((l) => l.filter((_, j) => j !== i))}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center justify-between gap-2 px-3 pb-3 pt-2">
        <input
          ref={seletor}
          type="file"
          multiple
          className="hidden"
          aria-label="Escolher arquivos"
          onChange={(e) => {
            const lista = e.target.files ? [...e.target.files] : [];
            e.target.value = "";
            setArquivos((atual) => [...atual, ...lista].slice(0, MAX_ANEXOS_POR_MENSAGEM));
          }}
        />
        <button
          type="button"
          className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-slate-300 text-slate-600 hover:bg-slate-100 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700"
          aria-label="Adicionar arquivos"
          title="Adicionar arquivos (fotos, PDF, Word, Excel, DWG, ZIP…)"
          disabled={respondendo || enviando || arquivos.length >= MAX_ANEXOS_POR_MENSAGEM}
          onClick={() => seletor.current?.click()}
        >
          <Plus className="h-5 w-5" aria-hidden />
        </button>
        <div className="flex min-w-0 items-center gap-2">
          {bloqueado && <span className="truncate text-xs text-slate-500 dark:text-slate-400">{bloqueado}</span>}
          {respondendo && aoParar ? (
            <button type="button" onClick={aoParar} className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-slate-800 text-white hover:bg-slate-700 dark:bg-slate-200 dark:text-slate-900" aria-label="Parar a resposta" title="Parar">
              <Square className="h-4 w-4" aria-hidden />
            </button>
          ) : (
            <button
              type="button"
              onClick={enviar}
              disabled={!pode}
              className="inline-flex h-9 w-9 items-center justify-center rounded-full bg-gta-indigo text-white hover:bg-gta-indigo/90 disabled:cursor-not-allowed disabled:bg-slate-300 dark:disabled:bg-slate-600"
              aria-label="Enviar"
              title="Enviar (Enter)"
            >
              <ArrowUp className="h-5 w-5" aria-hidden />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
