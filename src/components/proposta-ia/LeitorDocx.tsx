"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

/**
 * Mostra um .docx na própria tela, página por página, como o Word mostraria:
 * o arquivo é baixado da rota e desenhado no navegador (docx-preview), sem
 * mandá-lo a nenhum serviço de fora.
 *
 * `versao` muda a cada texto novo: é o que faz o leitor buscar o arquivo de novo.
 *
 * A página tem a largura do A4. Onde ela não cabe (celular, janela estreita), o
 * leitor a reduz por inteiro até caber, em vez de cortá-la ou obrigar a rolar
 * para o lado.
 *
 * O docx-preview desenha as fotos, mas deixa uma caixa vazia no lugar dos
 * gráficos nativos do Word; o mesmo redesenho em SVG do PDF (ver
 * lib/documento/impressao.ts) os põe na prévia, a partir dos dados do arquivo.
 */
export function LeitorDocx({ url, versao, className = "" }: { url: string; versao: number; className?: string }) {
  const corpo = useRef<HTMLDivElement>(null);
  const estilos = useRef<HTMLDivElement>(null);
  const caixa = useRef<HTMLDivElement>(null);
  /** Largura da página sem redução, medida logo depois de desenhar. */
  const larguraPagina = useRef(0);
  const [estado, setEstado] = useState<"carregando" | "pronto" | "erro">("carregando");

  const ajustarEscala = useCallback(() => {
    const el = caixa.current;
    const alvo = corpo.current;
    if (!el || !alvo || !larguraPagina.current) return;
    // 32 = o respiro do wrapper em volta da página (16 px de cada lado).
    const escala = Math.min(1, el.clientWidth / (larguraPagina.current + 32));
    alvo.style.zoom = escala < 1 ? String(escala) : "";
  }, []);

  useEffect(() => {
    const el = caixa.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const obs = new ResizeObserver(ajustarEscala);
    obs.observe(el);
    return () => obs.disconnect();
  }, [ajustarEscala]);

  useEffect(() => {
    let cancelado = false;
    setEstado("carregando");
    (async () => {
      try {
        const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}v=${versao}`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        // Carregados só aqui: a biblioteca é grande e só esta tela a usa.
        const [{ renderAsync }, { desenharGraficos, tirarLinksInseguros }] = await Promise.all([import("docx-preview"), import("@/lib/documento/impressao")]);
        if (cancelado || !corpo.current || !estilos.current) return;
        corpo.current.innerHTML = "";
        corpo.current.style.zoom = "";
        estilos.current.innerHTML = "";
        await renderAsync(blob, corpo.current, estilos.current, {
          className: "docx",
          inWrapper: true,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
          // HTML embutido no .docx rodaria script na origem da plataforma.
          renderAltChunks: false,
        });
        if (cancelado) return;
        tirarLinksInseguros(corpo.current);
        // Um gráfico que não se deixe redesenhar fica como a caixa vazia; o resto da prévia segue.
        await desenharGraficos(corpo.current, blob).catch(() => undefined);
        if (cancelado) return;
        larguraPagina.current = corpo.current.querySelector<HTMLElement>("section.docx")?.offsetWidth ?? 0;
        ajustarEscala();
        setEstado("pronto");
      } catch {
        if (!cancelado) setEstado("erro");
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [url, versao, ajustarEscala]);

  return (
    <div ref={caixa} className={`leitor-docx relative overflow-auto rounded-lg border border-slate-200 bg-slate-200 dark:border-slate-700 dark:bg-slate-800 ${className}`}>
      <div ref={estilos} />
      <div ref={corpo} aria-label="Prévia do documento" />
      {estado === "carregando" && (
        <div className="absolute inset-0 flex items-center justify-center gap-2 bg-slate-200/80 text-sm text-slate-600 dark:bg-slate-800/80 dark:text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
          Montando a prévia do documento…
        </div>
      )}
      {estado === "erro" && (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-red-700 dark:text-red-300">
          Não foi possível mostrar a prévia. Use “Baixar prévia” para abrir o arquivo no Word.
        </div>
      )}
    </div>
  );
}
