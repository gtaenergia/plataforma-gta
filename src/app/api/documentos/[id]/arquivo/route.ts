import { NextResponse } from "next/server";
import { contentTypeDe } from "@/lib/documentos/arquivos";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { pareceId } from "@/lib/documentos/envio";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Baixa o arquivo do documento. Servido por esta rota, e não como arquivo público: exige sessão. */
export async function GET(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getDocumentosStore();
  const documento = pareceId(id) ? await store.get(id) : null;
  const bytes = documento ? await store.conteudo(documento.id) : null;
  if (!documento || !bytes) return NextResponse.json({ error: "Documento não encontrado." }, { status: 404 });

  // Content-Disposition conforme RFC 5987: filename= ASCII (reserva) + filename* UTF-8.
  const ascii = documento.nomeArquivo.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(documento.nomeArquivo).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": contentTypeDe(documento.nomeArquivo),
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${utf8}`,
      "Content-Length": String(bytes.length),
      // Quem envia é qualquer pessoa da equipe: o navegador baixa, sem adivinhar o tipo.
      "X-Content-Type-Options": "nosniff",
      // O documento é trocado pelo mesmo endereço: sem isto, o navegador serviria a versão antiga.
      "Cache-Control": "private, no-store",
    },
  });
}
