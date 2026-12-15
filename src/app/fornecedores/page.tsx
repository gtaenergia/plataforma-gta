import { AppHeader } from "@/components/AppHeader";
import { FornecedoresList } from "@/components/fornecedores/FornecedoresList";
import { BackLink, PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/session";

/**
 * Fornecedores de materiais e equipamentos elétricos: com quem falar e como
 * pedir cotação. Chega-se aqui pelo menu do usuário (com Calendário e Ajuda),
 * pelo cartão da tela inicial e por Preços de materiais. É um cadastro à parte
 * do CRM e do Financeiro: todo mundo logado consulta e cadastra, e só o
 * administrador exclui.
 */
export default async function FornecedoresPage() {
  const user = await requirePageUser();

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="app-container py-8">
        <BackLink href="/">Voltar</BackLink>
        <div className="mt-2">
          <PageHeader
            title="Fornecedores"
            subtitle="Contatos de quem fornece materiais e equipamentos elétricos, as condições de cada um e como pedir cotação."
          />
        </div>
        <div className="mt-6">
          <FornecedoresList podeExcluir={user.role === "admin"} />
        </div>
      </main>
    </div>
  );
}
