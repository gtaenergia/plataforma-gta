import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/session";
import { lerCorpoLimitado } from "@/lib/http/corpo-limitado";
import { pareceId } from "@/lib/documentos/envio";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { ConversaCheia, enderecoDaConversa, registrarAnexo } from "@/lib/proposta-ia/conversa/anexos";
import { limparRestosDaConversa } from "@/lib/proposta-ia/conversa/exclusao";
import { MAX_ANEXOS_POR_CONVERSA, MAX_BYTES_ANEXO, anexoPublico } from "@/lib/proposta-ia/conversa/tipos";

export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };
const corpoSchema = z.object({ url: z.string().url().max(2000), nome: z.string().trim().min(1).max(300) });
/** O pedido traz só um endereço e um nome: o esquema acima cabe com folga. */
const MAX_BYTES_DO_PEDIDO = 8 * 1024;

/**
 * Registra um arquivo que o navegador acabou de mandar direto ao
 * armazenamento: confere que ele está na pasta desta conversa, lê o conteúdo
 * e guarda o anexo.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  if (!pareceId(id)) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  const store = getConversasStore();
  let body: unknown;
  try {
    const corpo = await lerCorpoLimitado(req, MAX_BYTES_DO_PEDIDO);
    if (!corpo) return NextResponse.json({ error: "Pedido grande demais." }, { status: 413 });
    body = JSON.parse(corpo.toString("utf8"));
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = corpoSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });
  const { url, nome } = parsed.data;
  // Só o nosso armazenamento e só a pasta desta conversa: nunca um endereço qualquer vindo do navegador.
  if (!enderecoDaConversa(url, id)) return NextResponse.json({ error: "Arquivo fora da conversa." }, { status: 422 });
  // A conversa foi excluída enquanto o arquivo subia direto ao armazenamento: ele sai também.
  if (!(await store.get(id))) {
    await limparRestosDaConversa(id);
    return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  }
  if ((await store.anexos(id)).length >= MAX_ANEXOS_POR_CONVERSA) return NextResponse.json({ error: new ConversaCheia().message }, { status: 409 });
  try {
    const r = await fetch(url);
    if (!r.ok) return NextResponse.json({ error: "O arquivo não foi encontrado no armazenamento." }, { status: 404 });
    const bytes = await lerCorpoLimitado(r, MAX_BYTES_ANEXO);
    if (!bytes?.length) return NextResponse.json({ error: "Tamanho de arquivo inválido." }, { status: 413 });
    const anexo = await registrarAnexo({ conversaId: id, nome, bytes, onde: { url, blob: true }, quem: { email: me.email, nome: me.name || me.email } });
    if (!(await store.get(id))) {
      await limparRestosDaConversa(id);
      return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
    }
    return NextResponse.json({ anexo: anexoPublico(anexo) }, { status: 201 });
  } catch (e) {
    if (e instanceof ConversaCheia) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error("Proposta em conversa: o anexo enviado direto não foi registrado —", e);
    return NextResponse.json({ error: "Não foi possível registrar o arquivo agora. Tente de novo." }, { status: 502 });
  }
}
