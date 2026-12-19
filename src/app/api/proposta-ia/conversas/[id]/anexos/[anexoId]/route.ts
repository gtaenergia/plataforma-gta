import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { abreNoNavegador, abrirOriginal } from "@/lib/proposta-ia/conversa/anexos";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string; anexoId: string }> };

/**
 * O arquivo, pela sessão. PDF e foto abrem no navegador (a miniatura usa este
 * endereço); o resto baixa; `?baixar=1` sempre baixa. Vai em fluxo: um
 * arquivo de 25 MB não cabe numa resposta só da função.
 */
export async function GET(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id, anexoId } = await ctx.params;
  const store = getConversasStore();
  const a = pareceId(id) && pareceId(anexoId) ? await store.anexo(anexoId) : null;
  // A conversa também precisa existir: se a exclusão falhou depois de apagar a conversa, o registro do anexo não abre mais.
  if (!a || a.conversaId !== id || !(await store.get(id))) return NextResponse.json({ error: "Anexo não encontrado." }, { status: 404 });
  if (a.semOriginal) return NextResponse.json({ error: "Este arquivo é de uma proposta antiga e não foi guardado na plataforma." }, { status: 410 });
  let corpo: ReadableStream<Uint8Array>;
  try {
    corpo = await abrirOriginal(a);
  } catch (e) {
    console.error("Proposta em conversa: o anexo não foi lido —", e);
    return NextResponse.json({ error: "Não foi possível abrir o arquivo agora. Tente de novo." }, { status: 502 });
  }
  const baixar = new URL(req.url).searchParams.has("baixar") || !abreNoNavegador(a);
  // Content-Disposition conforme RFC 5987: filename= ASCII (reserva) + filename* UTF-8.
  const ascii = a.nome.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(a.nome).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(corpo, {
    headers: {
      "Content-Type": baixar && !abreNoNavegador(a) ? "application/octet-stream" : a.contentType,
      "Content-Disposition": `${baixar ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${utf8}`,
      "Content-Length": String(a.tamanho),
      // Quem envia é qualquer pessoa da equipe: o navegador não adivinha o tipo.
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=86400",
    },
  });
}
