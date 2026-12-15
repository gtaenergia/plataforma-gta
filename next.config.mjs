/** @type {import('next').NextConfig} */
const nextConfig = {
  // docxtemplater/pizzip precisam ser tratados como externos no servidor
  serverExternalPackages: ["docxtemplater", "pizzip"],
  /**
   * Cabeçalhos de segurança.
   *
   * A Vercel já envia `Strict-Transport-Security`; o resto não vinha ninguém.
   *
   * A CSP aqui é DELIBERADAMENTE parcial. Um `default-src`/`script-src`
   * completo exigiria nonce em cada script embutido — inclusive o que aplica o
   * tema antes da primeira pintura — e uma CSP mal calibrada não avisa: ela
   * quebra a tela em silêncio no navegador de alguém. As diretivas abaixo não
   * dependem de nonce e não têm como quebrar nada:
   *
   * - `frame-ancestors 'none'` impede que a plataforma seja embutida num
   *   iframe invisível para roubar cliques em "Aprovar orçamento";
   * - `base-uri 'self'` bloqueia a reescrita de URLs relativas por um <base>
   *   injetado;
   * - `form-action 'self'` impede que um formulário poste para fora.
   */
  async headers() {
    return [
      // Financeiro: nenhuma página nem resposta vai para cache de navegador,
      // proxy ou botão "voltar" de um computador compartilhado, e nada é
      // indexado — pró-labore e cartões dos sócios não ficam em disco alheio.
      {
        source: "/financeiro/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, private, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/financeiro",
        headers: [
          { key: "Cache-Control", value: "no-store, private, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/api/financeiro/:path*",
        headers: [
          { key: "Cache-Control", value: "no-store, private, max-age=0" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
        ],
      },
      {
        source: "/:path*",
        headers: [
          {
            key: "Content-Security-Policy",
            value: "frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'",
          },
          // Redundante com frame-ancestors, para navegador antigo que só
          // entende este.
          { key: "X-Frame-Options", value: "DENY" },
          // Impede que um anexo .txt enviado por alguém seja interpretado como
          // HTML e execute script na nossa origem.
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
          },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // A aba "Tracker" virou "Apontamentos", e "Apontamentos" virou
      // "Expediente" quando passou a ter as metas do dia. As notificações de
      // novidade já saíram com os links antigos, e pode haver favorito salvo —
      // os dois apontam direto para o destino final, sem redirecionar duas vezes.
      //
      // TEMPORÁRIOS na primeira publicação: o navegador guarda o permanente
      // para sempre, e se o Expediente precisar ser revertido quem já tiver
      // acessado ficaria preso num endereço que deixou de existir. Depois que
      // ele assentar em produção, podem virar permanentes.
      { source: "/tracker", destination: "/expediente", permanent: false },
      { source: "/apontamentos", destination: "/expediente", permanent: false },
      // "Clientes" saiu de Operações e mora no CRM: é dele que nascem as
      // negociações. Mesma tabela, mesma /api/clientes — só o lugar na
      // navegação mudou. O redirecionamento cobre favorito salvo.
      { source: "/clientes", destination: "/crm/clientes", permanent: true },
      // A aba chegou a se chamar "Empresas" (nome do RD Station) por algumas
      // versões — links e favoritos desse período continuam chegando.
      { source: "/crm/empresas", destination: "/crm/clientes", permanent: true },
      { source: "/crm/empresas/:id", destination: "/crm/clientes/:id", permanent: true },
    ];
  },
  // Garante que os moldes .docx sejam empacotados na build de produção (Vercel)
  outputFileTracingIncludes: {
    "/api/gerar": ["./src/services/**/*.docx"],
    // A rota que regenera o .docx (Rev 00 da esteira) lê os moldes por caminho
    // dinâmico — precisa empacotá-los no bundle serverless dela também.
    "/api/orcamentos/[id]/gerar-docx": ["./src/services/**/*.docx"],
    // A proposta com IA monta o .docx na prévia e confere a referência ao salvar.
    "/api/proposta-ia/[id]/previa": ["./src/services/**/*.docx"],
    "/api/proposta-ia/redigir": ["./src/services/**/*.docx"],
    "/api/proposta-ia/[id]/alterar": ["./src/services/**/*.docx"],
  },
};

export default nextConfig;
