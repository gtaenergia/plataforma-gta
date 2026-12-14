import { NextResponse } from "next/server";
import { getManuaisStore } from "@/lib/ajuda/manuais-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** Baixa o PDF do manual. Servido por esta rota, e não como arquivo público: exige sessão. */
export async function GET(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getManuaisStore();
  const manual = pareceId(id) ? await store.get(id) : null;
  const bytes = manual ? await store.conteudo(manual.id) : null;
  if (!manual || !bytes) return NextResponse.json({ error: "Manual não encontrado." }, { status: 404 });

  // Content-Disposition conforme RFC 5987: filename= ASCII (reserva) + filename* UTF-8.
  const ascii = manual.nomeArquivo.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(manual.nomeArquivo).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`,
      "Content-Length": String(bytes.length),
      // O manual é trocado pelo mesmo endereço: sem isto, o navegador serviria a versão antiga.
      "Cache-Control": "private, no-store",
    },
  });
}
