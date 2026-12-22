/**
 * Para onde ir depois do login.
 *
 * O `?next=` da tela de login vem da URL, ou seja, de quem montou o link. Sem
 * filtro, ele ia direto para `router.replace`, que aceita qualquer endereço:
 *
 * - `?next=javascript:…//` executava o script DENTRO da plataforma, já com a
 *   sessão recém-aberta (reproduzido em 22/12/2026);
 * - `?next=https://site-falso` levava a pessoa, logo após digitar a senha, para
 *   uma cópia da tela pedindo "senha incorreta, tente de novo".
 *
 * Só passa caminho desta própria plataforma. Na dúvida, a página inicial.
 */

/** Origem que não existe: serve só para descobrir se o endereço sai daqui. */
const BASE = "http://interno.invalid";

export function destinoSeguro(next: string | null | undefined): string {
  if (!next || !next.startsWith("/")) return "/";
  let url: URL;
  try {
    // É o mesmo interpretador do navegador: `//site`, `/\site` e `/<tab>/site`
    // viram outra origem aqui, exatamente como virariam lá.
    url = new URL(next, BASE);
  } catch {
    return "/";
  }
  if (url.origin !== BASE) return "/";
  // Voltar para o login faria um laço; uma rota de API mostraria JSON cru.
  if (url.pathname === "/login" || url.pathname === "/api" || url.pathname.startsWith("/api/")) return "/";
  // `/.//site` normaliza para `//site`: sem isto, sairia daqui na segunda leitura.
  if (url.pathname.startsWith("//")) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}
