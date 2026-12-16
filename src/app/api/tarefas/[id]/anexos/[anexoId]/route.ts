import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { abreNoNavegador, contentTypeDe, podeExcluirAnexo } from "@/lib/tasks/anexos";
import { apagarArquivo, getAnexosTarefaStore, lerArquivo } from "@/lib/tasks/anexos-store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string; anexoId: string }> };

async function acharAnexo(ctx: Ctx) {
  const { id, anexoId } = await ctx.params;
  if (!pareceId(id) || !pareceId(anexoId)) return null;
  const anexo = await getAnexosTarefaStore().get(anexoId);
  return anexo && anexo.tarefaId === id ? anexo : null;
}

/**
 * O arquivo. PDF e foto abrem no navegador (a miniatura da tela usa este
 * endereço); o resto é baixado. Com `?baixar=1`, sempre baixa.
 */
export async function GET(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const anexo = await acharAnexo(ctx);
  if (!anexo) return NextResponse.json({ error: "Anexo não encontrado." }, { status: 404 });

  let bytes: Buffer;
  try {
    bytes = await lerArquivo(anexo);
  } catch (e) {
    console.error("Anexo de tarefa: o arquivo não foi lido —", e);
    return NextResponse.json({ error: "Não foi possível abrir o arquivo agora. Tente de novo." }, { status: 502 });
  }

  const baixar = new URL(req.url).searchParams.has("baixar") || !abreNoNavegador(anexo.nome);
  // Content-Disposition conforme RFC 5987: filename= ASCII (reserva) + filename* UTF-8.
  const ascii = anexo.nome.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const utf8 = encodeURIComponent(anexo.nome).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new NextResponse(new Uint8Array(bytes), {
    headers: {
      "Content-Type": contentTypeDe(anexo.nome),
      "Content-Disposition": `${baixar ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${utf8}`,
      "Content-Length": String(bytes.length),
      // Quem envia é qualquer pessoa da equipe: o navegador não adivinha o tipo.
      "X-Content-Type-Options": "nosniff",
      // O arquivo de um anexo nunca muda (trocar é enviar outro): pode ficar guardado no navegador.
      "Cache-Control": "private, max-age=86400",
    },
  });
}

/** Exclui o anexo: quem enviou ou um administrador. */
export async function DELETE(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const anexo = await acharAnexo(ctx);
  if (!anexo) return NextResponse.json({ error: "Anexo não encontrado." }, { status: 404 });
  if (!podeExcluirAnexo(anexo, { email: me.email, admin: me.role === "admin" })) {
    return NextResponse.json({ error: "Só quem enviou o arquivo ou um administrador pode excluí-lo." }, { status: 403 });
  }
  // O arquivo sai primeiro: se falhar, o registro fica e a pessoa pode tentar de novo.
  if (!(await apagarArquivo(anexo))) {
    return NextResponse.json({ error: "Não foi possível excluir o arquivo agora. Tente de novo." }, { status: 502 });
  }
  await getAnexosTarefaStore().remove(anexo.id);
  return NextResponse.json({ ok: true });
}
