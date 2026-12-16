"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Check, Copy, Ellipsis, EllipsisVertical, Share, Smartphone, SquarePlus, X } from "lucide-react";
import { ROTULO_INSTALAR_APLICATIVO } from "@/lib/produtos/menu-do-usuario";
import {
  abertaPeloApp,
  assinarInstalacao,
  estadoDaInstalacao,
  estadoDaInstalacaoNoServidor,
  pedirInstalacao,
  plataformaInstalavel,
  type PlataformaInstalavel,
} from "@/lib/pwa/instalacao";

/**
 * Item "Instalar aplicativo" do menu do usuário. Não aparece no computador nem
 * quando a plataforma já está aberta pelo app instalado.
 *
 * O menu só é montado depois de um clique, nunca no servidor: por isso o
 * navegador pode ser lido direto no render, sem efeito e sem o item piscar.
 */
export function ItemInstalarAplicativo({
  onFecharMenu,
  onMostrarPassos,
}: {
  onFecharMenu: () => void;
  onMostrarPassos: (plataforma: PlataformaInstalavel) => void;
}) {
  const { instalada } = useSyncExternalStore(assinarInstalacao, estadoDaInstalacao, estadoDaInstalacaoNoServidor);
  if (typeof navigator === "undefined" || instalada || abertaPeloApp()) return null;
  const plataforma = plataformaInstalavel(navigator.userAgent, navigator.maxTouchPoints);
  if (!plataforma) return null;

  async function instalar(p: PlataformaInstalavel) {
    onFecharMenu();
    // No Android, a janela do próprio sistema; sem ela, os passos pelo menu do navegador.
    if (p === "android" && (await pedirInstalacao())) return;
    onMostrarPassos(p);
  }

  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => void instalar(plataforma)}
      className="toque flex w-full items-center justify-between px-4 py-2.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-700"
    >
      <span>{ROTULO_INSTALAR_APLICATIVO}</span>
      <Smartphone className="h-4 w-4" aria-hidden />
    </button>
  );
}

function Passo({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gta-navy text-xs font-semibold text-white dark:bg-slate-600">
        {n}
      </span>
      <span className="pt-0.5">{children}</span>
    </li>
  );
}

/** Ícone no meio da frase. `fimDaFrase`: sem a margem da direita, colado ao ponto final. */
function Icone({ children, fimDaFrase }: { children: ReactNode; fimDaFrase?: boolean }) {
  return <span className={`${fimDaFrase ? "ml-1" : "mx-1"} inline-flex translate-y-0.5 text-gta-navy dark:text-slate-200`}>{children}</span>;
}

function CopiarEndereco() {
  const [copiado, setCopiado] = useState(false);
  const campo = useRef<HTMLInputElement>(null);
  const endereco = typeof window === "undefined" ? "" : window.location.origin;

  async function copiar() {
    let ok = false;
    try {
      await navigator.clipboard.writeText(endereco);
      ok = true;
    } catch {
      // Sem permissão para a área de transferência: seleciona o endereço e
      // tenta o jeito antigo. Se nem assim, ele fica selecionado para a pessoa
      // copiar com um toque longo.
      campo.current?.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      }
    }
    if (!ok) return;
    setCopiado(true);
    setTimeout(() => setCopiado(false), 2000);
  }

  return (
    <div className="mt-2 flex flex-col items-start gap-2">
      <input
        ref={campo}
        readOnly
        value={endereco}
        aria-label="Endereço da plataforma"
        onFocus={(e) => e.currentTarget.select()}
        className="w-full rounded bg-slate-100 px-2 py-1.5 font-mono text-xs text-slate-700 outline-none dark:bg-slate-700 dark:text-slate-200"
      />
      <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => void copiar()}>
        {copiado ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
        {copiado ? "Endereço copiado" : "Copiar endereço"}
      </button>
    </div>
  );
}

/** Os passos de instalação, quando o sistema não instala com um toque. */
export function JanelaInstalarAplicativo({ plataforma, onFechar }: { plataforma: PlataformaInstalavel | null; onFechar: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const fechar = useRef(onFechar);
  fechar.current = onFechar;
  const aberta = plataforma !== null;

  useEffect(() => {
    if (!aberta) return;
    ref.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && fechar.current();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [aberta]);

  if (!plataforma) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/50 p-3 sm:items-center"
      onMouseDown={(e) => e.target === e.currentTarget && onFechar()}
    >
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="instalar-aplicativo-titulo"
        className="w-full max-w-sm rounded-xl bg-white text-slate-700 shadow-2xl outline-none dark:bg-slate-800 dark:text-slate-200"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3 dark:border-slate-700">
          <h2 id="instalar-aplicativo-titulo" className="section-title">
            {ROTULO_INSTALAR_APLICATIVO}
          </h2>
          <button type="button" className="icon-btn" onClick={onFechar} aria-label="Fechar">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 px-5 py-4 text-sm leading-relaxed">
          {plataforma === "iphone-safari" && (
            <>
              <ol className="space-y-3">
                <Passo n={1}>
                  Toque em
                  <Icone>
                    <Share className="h-4 w-4" aria-hidden />
                  </Icone>
                  <strong>Compartilhar</strong>, na barra do Safari. Se o botão não estiver à vista, toque antes em
                  <Icone fimDaFrase>
                    <Ellipsis className="h-4 w-4" aria-label="Mais opções" />
                  </Icone>
                  .
                </Passo>
                <Passo n={2}>
                  Na lista, toque em
                  <Icone>
                    <SquarePlus className="h-4 w-4" aria-hidden />
                  </Icone>
                  <strong>Adicionar à Tela de Início</strong> e depois em <strong>Adicionar</strong>.
                </Passo>
              </ol>
              <p>Depois, abra a plataforma pelo ícone GTA na tela de início e entre com seu e-mail e senha.</p>
            </>
          )}

          {plataforma === "iphone-outro" && (
            <>
              <p>No iPhone, a instalação é feita pelo Safari.</p>
              <ol className="space-y-3">
                <Passo n={1}>
                  Copie o endereço da plataforma.
                  <CopiarEndereco />
                </Passo>
                <Passo n={2}>
                  Abra o Safari, cole o endereço e toque em <strong>Instalar aplicativo</strong>, no menu do usuário.
                </Passo>
              </ol>
            </>
          )}

          {plataforma === "android" && (
            <>
              <ol className="space-y-3">
                <Passo n={1}>
                  Toque no menu
                  <Icone>
                    <EllipsisVertical className="h-4 w-4" aria-hidden />
                  </Icone>
                  do navegador, no canto superior direito.
                </Passo>
                <Passo n={2}>
                  Toque em <strong>Instalar app</strong> e confirme. Em algumas versões, a opção se chama <strong>Adicionar à tela inicial</strong>.
                </Passo>
              </ol>
              <p>
                Se aparecer <strong>Abrir app</strong>, a plataforma já está instalada.
              </p>
            </>
          )}
        </div>

        <div className="flex justify-end border-t border-slate-100 px-5 py-3 dark:border-slate-700">
          <button type="button" className="btn-secondary" onClick={onFechar}>
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}
