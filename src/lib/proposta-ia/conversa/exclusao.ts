import fs from "node:fs";
import path from "node:path";
import type { User } from "@/lib/users/types";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { PREFIXO_BLOB } from "./anexos";
import { aprovacaoDaConversa } from "./aprovacao";
import { getConversasStore } from "./store";
import type { Conversa } from "./tipos";

/**
 * Exclusão de uma conversa da Proposta com IA (pedido do dono, 19/12/2026).
 *
 * - Quem exclui: quem abriu a conversa ou um administrador (o padrão de
 *   Aprovações).
 * - Proposta em Aprovações: não exclui; exclui-se a aprovação antes.
 * - O rascunho da proposta com IA é o documento desta conversa e sai junto.
 *   O que já foi para um configurador fica em Propostas (abre no configurador).
 * - Os arquivos saem do armazenamento pelo prefixo da conversa, o que também
 *   pega um envio direto que não chegou a ser registrado. As cópias na Files
 *   API vencem sozinhas em 90 dias e não são apagadas aqui: a proposta
 *   duplicada de uma antiga do formulário pode usar a mesma cópia.
 * - O número não volta: a contagem única nunca desce (lib/propostas/numeracao.ts).
 */

export class ExclusaoRecusada extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** Quem pode excluir a conversa (a tela usa para mostrar o botão; o servidor confere de novo). */
export function podeExcluirConversa(c: Pick<Conversa, "criadoPor">, me: Pick<User, "email" | "role">): boolean {
  return me.role === "admin" || c.criadoPor.trim().toLowerCase() === me.email.trim().toLowerCase();
}

export async function excluirConversa(id: string, me: User): Promise<void> {
  const store = getConversasStore();
  const c = await store.get(id);
  if (!c) throw new ExclusaoRecusada("Conversa não encontrada.", 404);
  if (!podeExcluirConversa(c, me)) throw new ExclusaoRecusada("Só quem abriu a conversa ou um administrador pode excluí-la.", 403);
  const orc = await aprovacaoDaConversa(c);
  if (orc) throw new ExclusaoRecusada(`A proposta desta conversa está em Aprovações (${orc.referencia}). Exclua a aprovação antes.`, 409);
  // A trava impede excluir no meio de uma resposta ou de um envio pela conversa.
  if (!(await store.travar(id, me.email, 120))) {
    throw new ExclusaoRecusada("Há uma resposta sendo escrita nesta conversa agora. Espere ela terminar e tente de novo.", 409);
  }
  try {
    // O rascunho sai ANTES da conversa: sem a conversa, "Abrir conversa" o
    // traria de volta numa conversa nova, como se fosse do formulário antigo.
    if (c.propostaId) {
      const propostas = getPropostaStore();
      const p = await propostas.get(c.propostaId);
      if (p && p.serviceKey === SERVICO_IA) await propostas.remove(p.id);
    }
    await store.excluir(id);
  } catch (e) {
    await store.soltar(id, me.email).catch(() => undefined);
    throw e;
  }
  // Depois do registro, sem impedir a exclusão se falhar (o padrão de Tarefas).
  await apagarArquivos(id).catch((e) => console.error("Proposta em conversa: arquivos da conversa excluída não saíram —", e));
}

/**
 * Arquivo que terminou de subir depois que a conversa foi excluída (o envio
 * não passa pela trava): o registro e o arquivo que sobraram saem também.
 */
export async function limparRestosDaConversa(id: string): Promise<void> {
  await getConversasStore()
    .excluir(id)
    .catch((e) => console.error("Proposta em conversa: registros que sobraram da conversa excluída não saíram —", e));
  await apagarArquivos(id).catch((e) => console.error("Proposta em conversa: arquivos que sobraram da conversa excluída não saíram —", e));
}

async function apagarArquivos(conversaId: string): Promise<void> {
  const prefixo = PREFIXO_BLOB(conversaId);
  if (process.env.BLOB_READ_WRITE_TOKEN) {
    const { list, del } = await import("@vercel/blob");
    let cursor: string | undefined;
    do {
      const r = await list({ prefix: prefixo, cursor });
      if (r.blobs.length) await del(r.blobs.map((b) => b.url));
      cursor = r.hasMore ? r.cursor : undefined;
    } while (cursor);
    return;
  }
  fs.rmSync(path.join(process.cwd(), "data", "uploads", prefixo), { recursive: true, force: true });
}
