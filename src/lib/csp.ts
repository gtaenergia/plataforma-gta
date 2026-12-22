/**
 * Política de conteúdo (CSP) das páginas: só roda script da própria plataforma.
 *
 * É a segunda barreira contra injeção. A primeira é nenhum texto virar código;
 * esta garante que, se um dia algum escapar, o navegador se recuse a executar:
 * `<script>` injetado, `onerror=` numa imagem e endereço `javascript:` são
 * todos bloqueados.
 *
 * Como funciona: cada página sai com um número sorteado na hora (nonce). O
 * Next carimba os próprios scripts com ele, e `strict-dynamic` deixa que eles
 * carreguem os demais pedaços do aplicativo. Script sem o carimbo não roda.
 *
 * O que ela NÃO restringe, de propósito: estilo, imagem e conexão. Bloqueá-los
 * pouco acrescenta depois que script de fora já não roda, e uma lista de
 * endereços esquecida quebraria envio de arquivo ou foto sem avisar.
 */

/** Diretivas que não dependem de nonce. As respostas da API usam só estas (next.config.mjs). */
export const CSP_BASE = "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";

export function politicaDePagina(nonce: string, desenvolvimento = process.env.NODE_ENV !== "production"): string {
  const script = [
    "'self'", // navegador antigo que não entende strict-dynamic
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    // O React usa eval só no modo de desenvolvimento.
    ...(desenvolvimento ? ["'unsafe-eval'"] : []),
  ].join(" ");
  // worker-src explícito: sem ele, o service worker (avisos no celular)
  // dependeria de como cada navegador aplica o strict-dynamic a ele.
  return `${CSP_BASE}; script-src ${script}; worker-src 'self' blob:`;
}

export function novoNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return btoa(String.fromCharCode(...bytes));
}

/** Cabeçalho interno com que o middleware entrega o nonce ao layout. */
export const CABECALHO_NONCE = "x-nonce";
