import { AppHeader } from "@/components/AppHeader";
import { ConhecimentoPainel } from "@/components/admin/ConhecimentoPainel";
import { DocumentosNaAssistente } from "@/components/admin/DocumentosNaAssistente";
import { BackLink, PageHeader } from "@/components/ui";
import { resumoComNome } from "@/lib/assistente/conhecimento-rotas";
import { getConhecimentoStore } from "@/lib/assistente/conhecimento-store";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { requirePageUser } from "@/lib/session";
import { documentosNoPainel } from "@/lib/documentos/consulta-da-assistente";
import { agendarLeituras, leituraHabilitada, origemDaPagina } from "@/lib/documentos/leitura-para-assistente";

// A conferência da leitura dos documentos segue depois da resposta, no tempo desta função.
export const maxDuration = 300;

/**
 * A base de conhecimento da assistente: arquivos em Markdown com o que é da
 * GTA e não está nos dados da plataforma (ver `lib/assistente/conhecimento.ts`).
 * Só administradores: o que está aqui orienta as respostas para toda a equipe.
 *
 * Abaixo, os documentos de Documentos lidos para a assistente (ver
 * `lib/documentos/na-assistente.ts`).
 */
export default async function AdminConhecimentoPage() {
  const user = await requirePageUser({ requireAdmin: true });
  const [arquivos, nomes, documentos] = await Promise.all([
    getConhecimentoStore().listar(),
    nomesDaEquipe(),
    // Uma falha dos documentos não pode tirar do administrador os arquivos da base: a seção mostra o erro sozinha.
    documentosNoPainel().catch((e) => {
      console.error("Conhecimento da assistente: os documentos não puderam ser listados —", e);
      return null;
    }),
  ]);
  agendarLeituras({ origem: await origemDaPagina() });

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin />
      <main className="app-container py-8">
        <div className="mb-6">
          <BackLink href="/admin">Painel do administrador</BackLink>
          <div className="mt-2">
            <PageHeader
              title="Conhecimento da assistente"
              subtitle="Procedimentos, regras e informações da GTA que a assistente consulta para responder."
            />
          </div>
        </div>
        <div className="space-y-6">
          <ConhecimentoPainel inicial={arquivos.map((a) => resumoComNome(a, nomes))} />
          <DocumentosNaAssistente inicial={documentos} leituraHabilitada={leituraHabilitada()} />
        </div>
      </main>
    </div>
  );
}
