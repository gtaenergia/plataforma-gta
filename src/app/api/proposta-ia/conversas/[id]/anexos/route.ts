import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { ConversaCheia, nomeDoAnexo, registrarAnexo, salvarOriginal } from "@/lib/proposta-ia/conversa/anexos";
import { limparRestosDaConversa } from "@/lib/proposta-ia/conversa/exclusao";
import { MAX_ANEXOS_POR_CONVERSA, MAX_BYTES_ANEXO, MAX_BYTES_ENVIO_DIRETO_PELA_ROTA, anexoPublico } from "@/lib/proposta-ia/conversa/tipos";

export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/** Em produção, acima de 4 MB o navegador manda direto ao armazenamento (o corpo de uma função da Vercel para em ~4,5 MB). */
const envioDireto = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

/** Os anexos da conversa e como a tela deve enviar os próximos. */
export async function GET(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getConversasStore();
  if (!pareceId(id) || !(await store.get(id))) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  return NextResponse.json({
    anexos: (await store.anexos(id)).map(anexoPublico),
    envio: { direto: envioDireto(), limiteDaRota: envioDireto() ? MAX_BYTES_ENVIO_DIRETO_PELA_ROTA : MAX_BYTES_ANEXO, maximo: MAX_BYTES_ANEXO },
  });
}

/** Um arquivo pela própria rota (multipart, campo `arquivo`): qualquer tipo, até o limite da rota. */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getConversasStore();
  if (!pareceId(id) || !(await store.get(id))) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  if ((await store.anexos(id)).length >= MAX_ANEXOS_POR_CONVERSA) {
    return NextResponse.json({ error: new ConversaCheia().message }, { status: 409 });
  }
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido." }, { status: 400 });
  }
  const arquivo = form.get("arquivo");
  if (!(arquivo instanceof File)) return NextResponse.json({ error: "Nenhum arquivo enviado." }, { status: 400 });
  if (arquivo.size === 0) return NextResponse.json({ error: "O arquivo está vazio." }, { status: 422 });
  const limite = envioDireto() ? MAX_BYTES_ENVIO_DIRETO_PELA_ROTA : MAX_BYTES_ANEXO;
  if (arquivo.size > limite) return NextResponse.json({ error: `O arquivo passa de ${Math.round(limite / 1024 / 1024)} MB.` }, { status: 413 });

  const bytes = Buffer.from(await arquivo.arrayBuffer());
  const anexoId = crypto.randomUUID();
  const nome = nomeDoAnexo(arquivo.name);
  try {
    const onde = await salvarOriginal(id, anexoId, nome, arquivo.type || "application/octet-stream", bytes);
    const anexo = await registrarAnexo({ conversaId: id, id: anexoId, nome, bytes, onde, quem: { email: me.email, nome: me.name || me.email } });
    // A conversa foi excluída enquanto o arquivo subia: o que ficou sai também.
    if (!(await store.get(id))) {
      await limparRestosDaConversa(id);
      return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
    }
    return NextResponse.json({ anexo: anexoPublico(anexo) }, { status: 201 });
  } catch (e) {
    if (e instanceof ConversaCheia) return NextResponse.json({ error: e.message }, { status: 409 });
    console.error("Proposta em conversa: o anexo não foi guardado —", e);
    return NextResponse.json({ error: "Não foi possível guardar o arquivo agora. Tente de novo." }, { status: 502 });
  }
}
