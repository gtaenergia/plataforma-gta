import { NextResponse } from "next/server";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { PREFIXO_BLOB } from "@/lib/proposta-ia/conversa/anexos";
import { MAX_ANEXOS_POR_CONVERSA, MAX_BYTES_ANEXO } from "@/lib/proposta-ia/conversa/tipos";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * A autorização para o navegador mandar um arquivo grande (4 a 25 MB) direto
 * ao armazenamento. Só para quem está logado, só para a pasta desta conversa
 * e só até 25 MB. Não há aviso de volta da Vercel (ele chegaria sem sessão):
 * o registro do arquivo é a chamada seguinte da tela, em /registrar.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getConversasStore();
  if (!pareceId(id) || !(await store.get(id))) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  if (!process.env.BLOB_READ_WRITE_TOKEN) return NextResponse.json({ error: "O envio direto não está disponível neste ambiente." }, { status: 503 });
  if ((await store.anexos(id)).length >= MAX_ANEXOS_POR_CONVERSA) {
    return NextResponse.json({ error: `A conversa já tem ${MAX_ANEXOS_POR_CONVERSA} anexos, o máximo.` }, { status: 409 });
  }
  let body: HandleUploadBody;
  try {
    body = (await req.json()) as HandleUploadBody;
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  try {
    const resposta = await handleUpload({
      body,
      request: req,
      onBeforeGenerateToken: async (pathname) => {
        if (!pathname.startsWith(PREFIXO_BLOB(id)) || pathname.includes("..")) throw new Error("Caminho de arquivo inválido.");
        return { maximumSizeInBytes: MAX_BYTES_ANEXO, addRandomSuffix: true };
      },
    });
    return NextResponse.json(resposta);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Envio recusado." }, { status: 400 });
  }
}
