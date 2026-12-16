import { redirect } from "next/navigation";

/** Endereço antigo (a página de alterações do formulário): a proposta agora é uma conversa. */
export default async function AlteracoesPropostaIaPage({ searchParams }: { searchParams: Promise<{ proposta?: string }> }) {
  const { proposta } = await searchParams;
  redirect(proposta ? `/nova/proposta-ia?proposta=${encodeURIComponent(proposta)}` : "/nova/proposta-ia");
}
