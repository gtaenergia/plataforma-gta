import { WandSparkles } from "lucide-react";
import { BackLink, Alert } from "@/components/ui";

/** Cabeçalho comum às duas páginas da proposta com IA. */
export function CabecalhoPropostaIa({ voltar, titulo, subtitulo }: { voltar: { href: string; rotulo: string }; titulo: string; subtitulo: string }) {
  return (
    <div className="mb-6">
      <BackLink href={voltar.href}>{voltar.rotulo}</BackLink>
      <h1 className="page-title mt-2 flex flex-wrap items-center gap-2.5">
        <WandSparkles className="h-7 w-7 shrink-0 text-gta-indigo dark:text-indigo-300" strokeWidth={1.75} aria-hidden />
        {titulo}
      </h1>
      <p className="mt-1 subtitle">{subtitulo}</p>
    </div>
  );
}

/** Sem a chave da API no servidor, a página explica em vez de quebrar. */
export function PropostaIaDesligada({ admin }: { admin: boolean }) {
  return (
    <Alert tone="amber" titulo="A proposta com IA ainda não está ativa.">
      {admin
        ? "Falta a chave da API da Anthropic (ANTHROPIC_API_KEY) nas variáveis de ambiente da Vercel. Depois de configurada, a página passa a funcionar no próximo deploy."
        : "Ela será liberada assim que a configuração for concluída. Enquanto isso, use os configuradores da página inicial."}
    </Alert>
  );
}
