"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import Link from "next/link";
import { Moon, Settings, Sun } from "lucide-react";
import { NotificacoesSino } from "./NotificacoesSino";
import { SeletorProdutoLista } from "./SeletorProduto";
import { Avatar } from "./ui";
import { ItemInstalarAplicativo, JanelaInstalarAplicativo } from "./pwa/InstalarAplicativo";
import type { PlataformaInstalavel } from "@/lib/pwa/instalacao";
import { itemAtivo, produtoDaRota, produtosVisiveis } from "@/lib/produtos/registry";

/**
 * `avatarUrl` chega por prop, e não por fetch. A versão anterior buscava
 * `/api/conta` num efeito, em TODAS as páginas, para obter um campo que o
 * componente de servidor já tinha em mãos — `requirePageUser()` devolve o
 * usuário inteiro. Era uma ida ao servidor por página só para isso, com a
 * consulta de sessão junto, e ainda fazia a foto aparecer depois do resto.
 */
export function AppHeaderCliente({
  userName,
  avatarUrl,
  isAdmin,
  financeiro,
}: {
  userName?: string;
  avatarUrl?: string;
  isAdmin?: boolean;
  /** Mostra o Financeiro no seletor de ferramentas (vem do cadastro, no servidor). */
  financeiro?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  /* A ferramenta ativa sai da rota, não de uma prop: assim as ~22 páginas que
     montam esta casca seguem intocadas, e um link direto abre no lugar certo. */
  const produto = produtoDaRota(pathname);
  const produtos = produtosVisiveis({ financeiro });
  const [menuAberto, setMenuAberto] = useState(false);
  const [navAberto, setNavAberto] = useState(false);
  const [dark, setDark] = useState(false);
  /* Fica aqui, e não no menu: o menu fecha ao tocar no item, e a janela com os
     passos precisa continuar aberta. */
  const [passosInstalar, setPassosInstalar] = useState<PlataformaInstalavel | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // estado inicial do tema (o script no <head> já aplicou a classe)
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);

  // fecha o menu do usuário ao clicar fora
  useEffect(() => {
    if (!menuAberto) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuAberto(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, [menuAberto]);

  // fecha o menu mobile ao trocar de rota
  useEffect(() => {
    setNavAberto(false);
  }, [pathname]);

  function alternarTema() {
    const novo = !dark;
    setDark(novo);
    document.documentElement.classList.toggle("dark", novo);
    try {
      localStorage.setItem("tema", novo ? "dark" : "light");
    } catch {
      /* localStorage indisponível — ignora */
    }
  }

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    // A conversa com o assistente fica só nesta aba, e sai junto com a sessão.
    try {
      for (const chave of Object.keys(sessionStorage)) if (chave.startsWith("gta-assistente")) sessionStorage.removeItem(chave);
    } catch {
      // Armazenamento indisponível: não há o que limpar.
    }
    router.replace("/login");
    router.refresh();
  }

  return (
    <header className="bg-gradient-to-r from-gta-navy to-gta-navy2 text-white">
      <div className="app-container flex items-center justify-between gap-2 py-3">
        {/* `min-w-0` para que a navegação possa encolher em vez de empurrar o
            perfil para fora da tela: o CRM tem sete itens, e num tablet eles
            não cabem inteiros ao lado da marca e do seletor. */}
        <div className="flex min-w-0 items-center gap-2 md:gap-4 lg:gap-6">
          {/* Hamburguer — só no mobile */}
          {userName && (
            <button
              type="button"
              onClick={() => setNavAberto((v) => !v)}
              className="acao-cabecalho acao-cabecalho-icone -ml-1 md:hidden"
              aria-label="Menu"
              aria-expanded={navAberto}
              aria-controls="mobile-nav"
            >
              <svg className="h-5 w-5" viewBox="0 0 20 20" fill="none" aria-hidden>
                {navAberto ? (
                  <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                ) : (
                  <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                )}
              </svg>
            </button>
          )}
          {/* `toque` só existe dentro da media query de dedo: no celular o link
              da marca tinha 32px de altura, abaixo do alvo mínimo. */}
          <Link href={produto.home} className="toque flex shrink-0 items-center gap-2.5" aria-label="GTA Energia">
            {/* A marca sobre o azul-marinho (opção 3, escolhida pelo dono em 15/12/2026):
                o ícone com a aba índigo clareada — a original (#533FFF) dava 2,3:1 sobre o
                navy e sumia; a clara (#8B80FF) dá 4,3:1 — e o logotipo oficial em branco,
                no lugar do "GTA Energia" digitado. As duas peças saem dos PNGs oficiais
                (gta-icon.png e gta-logo.png); se chegar o vetor da marca, é trocar aqui. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/gta-icone-fundo-escuro.png" alt="" className="h-8 w-auto" />
            {/* O logotipo só cabe a partir do desktop: no tablet, a navegação do CRM
                tem sete itens e o lado direito carrega engrenagem, sino, seletor e
                perfil. O ícone já identifica a marca. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/gta-logotipo-branco.png" alt="" className="h-[30px] w-auto md:hidden lg:block" />
          </Link>
          {!produto.navNaPagina && (
          <nav className="sem-barra-rolagem hidden min-w-0 items-center gap-1 overflow-x-auto text-sm md:flex">
            {produto.nav.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className={`shrink-0 whitespace-nowrap rounded px-3 py-1.5 transition ${
                  itemAtivo(pathname, item)
                    ? "bg-white/15 font-semibold text-white"
                    : "text-slate-300 hover:bg-white/10 hover:text-white"
                }`}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          )}
        </div>

        {userName && (
          <div className="flex shrink-0 items-center gap-2">
            {/* Como no RD Station, as configurações da ferramenta ficam atrás de
                uma engrenagem, fora do menu principal. */}
            {produto.config && (
              <Link
                href={produto.config.href}
                className="acao-cabecalho acao-cabecalho-icone"
                aria-label={`${produto.config.label} do ${produto.label}`}
                aria-current={itemAtivo(pathname, produto.config) ? "page" : undefined}
              >
                <Settings className="h-5 w-5" strokeWidth={1.75} aria-hidden />
              </Link>
            )}
            <NotificacoesSino />
            <div className="relative" ref={menuRef}>
            <button
              onClick={() => setMenuAberto((v) => !v)}
              className="acao-cabecalho gap-2 border border-white/25 px-2.5 text-sm sm:px-3"
              aria-haspopup="menu"
              aria-expanded={menuAberto}
            >
              <Avatar src={avatarUrl || undefined} name={userName} size={24} tone="header" />
              <span className="hidden max-w-[160px] truncate sm:inline">{userName}</span>
              <svg className={`h-3 w-3 transition ${menuAberto ? "rotate-180" : ""}`} viewBox="0 0 12 12" fill="none">
                <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>

            {menuAberto && (
              <div
                role="menu"
                className="absolute right-0 z-20 mt-2 w-56 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-lg border border-slate-200 bg-white text-slate-700 shadow-lg dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <div className="border-b border-slate-100 px-4 py-3 dark:border-slate-700">
                  <div className="hint">Sessão</div>
                  <div className="truncate text-sm font-semibold text-gta-navy dark:text-slate-100">{userName}</div>
                </div>
                {/* Trocar de ferramenta mora aqui, no menu da sessão — um botão
                    a menos no cabeçalho. Um item "Trocar para X" por ferramenta
                    que a pessoa enxerga (o Financeiro só para quem tem acesso).
                    No celular a gaveta continua listando todas à vista. */}
                {(() => {
                  const outras = produtos.filter((p) => p.key !== produto.key);
                  if (!outras.length) return null;
                  return (
                    <div className="border-b border-slate-100 dark:border-slate-700">
                      {outras.map((outra) => (
                        <MenuLink key={outra.key} href={outra.home} onNavigate={() => setMenuAberto(false)}>
                          <span className="font-medium">Trocar para {outra.label}</span>
                        </MenuLink>
                      ))}
                    </div>
                  );
                })()}
                <MenuLink href="/conta" onNavigate={() => setMenuAberto(false)}>
                  Minha conta
                </MenuLink>
                <MenuLink href="/calendario" onNavigate={() => setMenuAberto(false)}>
                  Calendário
                </MenuLink>
                {/* Consulta de todo dia, mas não uma etapa do trabalho: fica aqui, com o
                    Calendário, e não na barra de Operações (decisão do dono). Vale em
                    qualquer ferramenta — o contato do fornecedor serve a quem orça e a
                    quem paga. */}
                <MenuLink href="/fornecedores" onNavigate={() => setMenuAberto(false)}>
                  Fornecedores
                </MenuLink>
                {/* Modelos e documentos internos da GTA, por categoria. */}
                <MenuLink href="/documentos" onNavigate={() => setMenuAberto(false)}>
                  Documentos
                </MenuLink>
                {/* Usuários, cargos, planejamento e armazenamento ficam juntos no painel
                    (pedido do dono, 15/12/2026): eram quatro itens soltos aqui. */}
                {isAdmin && (
                  <MenuLink href="/admin" onNavigate={() => setMenuAberto(false)}>
                    Painel do administrador
                  </MenuLink>
                )}
                {/* O que diz respeito ao aparelho, e não ao trabalho: instalar e tema.
                    O item de instalar só aparece no navegador do celular. */}
                <div className="border-t border-slate-100 dark:border-slate-700">
                  <ItemInstalarAplicativo onFecharMenu={() => setMenuAberto(false)} onMostrarPassos={setPassosInstalar} />
                  <button
                    onClick={alternarTema}
                    role="menuitem"
                    className="toque flex w-full items-center justify-between px-4 py-2.5 text-left text-sm hover:bg-slate-50 dark:hover:bg-slate-700"
                  >
                    <span>Tema {dark ? "escuro" : "claro"}</span>
                    {dark ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}
                  </button>
                </div>
                <button
                  onClick={logout}
                  role="menuitem"
                  className="toque block w-full border-t border-slate-100 px-4 py-2.5 text-left text-sm text-red-600 hover:bg-slate-50 dark:border-slate-700 dark:text-red-400 dark:hover:bg-slate-700"
                >
                  Sair
                </button>
              </div>
            )}
            </div>
          </div>
        )}
      </div>

      {/* Navegação mobile (gaveta) */}
      {userName && navAberto && (
        <nav id="mobile-nav" className="border-t border-white/10 px-2 pb-2 md:hidden">
          <SeletorProdutoLista ativo={produto} produtos={produtos} onNavigate={() => setNavAberto(false)} />
          {produto.nav.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setNavAberto(false)}
              className={`block rounded px-3 py-2.5 text-sm transition ${
                itemAtivo(pathname, item)
                  ? "bg-white/15 font-semibold text-white"
                  : "text-slate-200 hover:bg-white/10 hover:text-white"
              }`}
            >
              {item.label}
            </Link>
          ))}
          {produto.config && (
            <Link
              href={produto.config.href}
              onClick={() => setNavAberto(false)}
              className={`block rounded px-3 py-2.5 text-sm transition ${
                itemAtivo(pathname, produto.config)
                  ? "bg-white/15 font-semibold text-white"
                  : "text-slate-200 hover:bg-white/10 hover:text-white"
              }`}
            >
              {produto.config.label}
            </Link>
          )}
        </nav>
      )}
      <div className="h-1 w-full bg-gta-orange" />
      <JanelaInstalarAplicativo plataforma={passosInstalar} onFechar={() => setPassosInstalar(null)} />
    </header>
  );
}

function MenuLink({ href, onNavigate, children }: { href: string; onNavigate: () => void; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      role="menuitem"
      onClick={onNavigate}
      /* `toque` só age no celular: os itens tinham 40px, abaixo do alvo. */
      className="toque block w-full px-4 py-2.5 text-sm hover:bg-slate-50 dark:hover:bg-slate-700"
    >
      {children}
    </Link>
  );
}
