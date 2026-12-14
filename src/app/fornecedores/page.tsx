import { AppHeader } from "@/components/AppHeader";
import { FornecedoresList } from "@/components/fornecedores/FornecedoresList";
import { PageHeader } from "@/components/ui";
import { requirePageUser } from "@/lib/session";

/**
 * Fornecedores de materiais e equipamentos elétricos: com quem falar e como
 * pedir cotação. Fica em Operações, e não no CRM nem no Financeiro: é de quem
 * orça e de quem compra, e todo mundo logado consulta e cadastra. Só o
 * administrador exclui.
 */
export default async function FornecedoresPage() {
  const user = await requirePageUser();

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="app-container py-8">
        <PageHeader
          title="Fornecedores"
          subtitle="Contatos de quem fornece materiais e equipamentos elétricos, as condições de cada um e como pedir cotação."
        />
        <div className="mt-6">
          <FornecedoresList podeExcluir={user.role === "admin"} />
        </div>
      </main>
    </div>
  );
}
