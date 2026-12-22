import { NextResponse, type NextRequest } from "next/server";
import {
  APARELHO_COOKIE,
  APARELHO_MAX_SECONDS,
  SESSION_COOKIE,
  emitirAparelho,
  verifySession,
  renewSession,
  precisaRenovar,
  maxAgeRestante,
} from "@/lib/auth";
import { CABECALHO_NONCE, novoNonce, politicaDePagina } from "@/lib/csp";
import { origemConfiavel } from "@/lib/financeiro/acesso-regras";

/**
 * Rotas chamadas por máquina, sem navegador nem cookie: cada uma confere o
 * próprio segredo.
 */
const chamadaPorMaquina = (pathname: string) => pathname.startsWith("/api/cron/") || pathname === "/api/integracoes/proposta";

/**
 * Rotas que emitem a sessão nova na própria resposta. Renovar ali a antiga, que
 * elas acabam de derrubar, poria as duas a disputar o mesmo cookie.
 */
const emiteSessao = (pathname: string) => pathname === "/api/conta/senha" || pathname === "/api/conta/encerrar-sessoes";

/**
 * Segue para a página ou rota. Páginas levam a política que só deixa rodar
 * script da plataforma (lib/csp.ts): o Next lê o nonce no cabeçalho da
 * REQUISIÇÃO e o navegador o cobra no da RESPOSTA — são precisos os dois.
 */
function seguir(req: NextRequest): NextResponse {
  if (req.nextUrl.pathname.startsWith("/api/")) return NextResponse.next();
  const nonce = novoNonce();
  const politica = politicaDePagina(nonce);
  const headers = new Headers(req.headers);
  headers.set(CABECALHO_NONCE, nonce);
  headers.set("Content-Security-Policy", politica);
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", politica);
  return res;
}

/**
 * Protege todas as rotas: sem sessão válida, redireciona para /login.
 * Exceções: /login, /api/login e assets estáticos (tratados pelo matcher).
 */
export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Outro site não dispara ação aqui com a sessão de ninguém — nem abre, sem a
  // pessoa perceber, uma sessão numa conta alheia (por isso antes do isPublic).
  // O cookie SameSite=Lax já barra a maior parte; isto cobre o login, os
  // subdomínios irmãos e o formulário que se passa por JSON.
  const soLeitura = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
  if (!soLeitura && pathname.startsWith("/api/") && !chamadaPorMaquina(pathname) && !origemConfiavel(req)) {
    return NextResponse.json({ error: "Requisição recusada: origem não confiável." }, { status: 403 });
  }

  const isPublic =
    pathname === "/login" ||
    pathname === "/api/login" ||
    pathname === "/api/logout" ||
    pathname === "/icon.png" ||
    pathname.startsWith("/api/cron/") || // cron da Vercel (protegido por CRON_SECRET na rota)
    // Integração do chat: sem sessão de navegador, autenticada por token na
    // própria rota (ver lib/integracao/regras.ts). Caminho exato, não prefixo:
    // uma rota nova em /api/integracoes não nasce pública sem querer.
    pathname === "/api/integracoes/proposta" ||
    pathname.startsWith("/brand/") || // logo e ícone da marca (acessíveis no login)
    // PWA: o navegador busca estes três SEM a sessão, e às vezes sem cookie
    // nenhum. Protegidos, o service worker chega como HTML da tela de login e
    // o registro falha — junto com ele, toda a notificação push. Nenhum
    // contém dado: são script estático, metadados do app e ícones.
    pathname === "/sw.js" ||
    pathname === "/manifest.webmanifest" ||
    pathname.startsWith("/icons/") ||
    // Ícone da Tela de Início do iPhone: o Safari o busca ao instalar, e a
    // pessoa pode instalar ainda na tela de login.
    pathname === "/apple-icon.png";
  if (isPublic) return seguir(req);

  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  const res = seguir(req);
  // Sessão deslizante: com o usuário ativo, empurra a validade para frente —
  // sem nunca passar do teto absoluto gravado no próprio token.
  if (precisaRenovar(session) && !emiteSessao(pathname)) {
    res.cookies.set(SESSION_COOKIE, await renewSession(session), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: maxAgeRestante(session),
    });
    // Quem está em uso é aparelho conhecido (ver `emitirAparelho`): estende o
    // prazo e cobre as sessões abertas antes de esta marca existir.
    res.cookies.set(APARELHO_COOKIE, await emitirAparelho(session.email, session), {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/api/login",
      maxAge: APARELHO_MAX_SECONDS,
    });
  }
  return res;
}

export const config = {
  // Roda em tudo, exceto assets do Next e favicon
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
