import { assistenteHabilitado } from "@/lib/assistente/config";
import { getCurrentUser } from "@/lib/session";
import { AssistenteChat } from "./AssistenteChat";

/**
 * O assistente da plataforma: o botão flutuante no canto inferior direito e o
 * painel de conversa. Montado uma vez, na raiz, para a conversa continuar
 * aberta enquanto a pessoa navega entre as telas.
 *
 * Só aparece para quem está autenticado e quando há chave da API no ambiente —
 * sem ela, a plataforma segue exatamente como era.
 */
export async function Assistente() {
  if (!assistenteHabilitado()) return null;
  let me: Awaited<ReturnType<typeof getCurrentUser>> = null;
  try {
    me = await getCurrentUser();
  } catch (e) {
    // Um tropeço aqui não pode derrubar a página inteira: o assistente só não aparece.
    console.error("Assistente: não foi possível identificar a sessão —", e);
  }
  if (!me || me.mustChangePassword) return null;
  // `key`: outra pessoa na mesma aba começa com o painel e a conversa zerados.
  return <AssistenteChat key={me.id} chave={me.id} primeiroNome={me.name.trim().split(/\s+/)[0] ?? ""} admin={me.role === "admin"} />;
}
