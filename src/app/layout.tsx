import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import "./globals.css";
import { AmbienteBanner } from "@/components/AmbienteBanner";
import { Assistente } from "@/components/assistente/Assistente";
import { CABECALHO_NONCE } from "@/lib/csp";

export const metadata: Metadata = {
  title: "Plataforma GTA",
  description: "Plataforma interna da GTA Energia — criação e histórico de propostas comerciais e gestão de tarefas",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

// Aplica o tema salvo antes da primeira pintura (evita "flash" de tema claro).
const themeScript = `(function(){try{var t=localStorage.getItem('tema');if(t==='dark'||(!t&&window.matchMedia('(prefers-color-scheme: dark)').matches)){document.documentElement.classList.add('dark');}}catch(e){}})();`;

export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  // Ler o cabeçalho também obriga toda página a ser montada por requisição. É
  // necessário: página pronta de antemão não teria o nonce, e o navegador
  // recusaria os scripts dela.
  const nonce = (await headers()).get(CABECALHO_NONCE) ?? undefined;
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        {/* suppressHydrationWarning: o navegador esconde o nonce, e o React estranharia a diferença. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-screen antialiased">
        <AmbienteBanner />
        {children}
        {/* O assistente flutua sobre qualquer tela; só existe com sessão e com a chave da API configurada. */}
        <Assistente />
      </body>
    </html>
  );
}
