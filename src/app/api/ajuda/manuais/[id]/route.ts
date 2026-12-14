import { NextResponse } from "next/server";
import { arquivoDoEnvio, campo } from "@/lib/ajuda/envio";
import { dadosDoManualSchema, nomeDoArquivo } from "@/lib/ajuda/manuais";
import { getManuaisStore } from "@/lib/ajuda/manuais-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

const NAO_ENCONTRADO = "Manual não encontrado.";

async function administrador(): Promise<{ erro: NextResponse } | { email: string; name: string }> {
  const me = await getCurrentUser();
  if (!me) return { erro: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) };
  if (me.role !== "admin") return { erro: NextResponse.json({ error: "Só administradores alteram os manuais." }, { status: 403 }) };
  return { email: me.email, name: me.name };
}

/**
 * Corrige o título ou a descrição e, se vier um arquivo, troca o PDF — é como
 * entra a versão nova de um manual, sem mudar o lugar dele na lista.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const me = await administrador();
  if ("erro" in me) return me.erro;
  const { id } = await ctx.params;
  const store = getManuaisStore();
  const atual = pareceId(id) ? await store.get(id) : null;
  if (!atual) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido (esperado multipart/form-data)." }, { status: 400 });
  }
  const dados = dadosDoManualSchema.safeParse({
    titulo: campo(form, "titulo") ?? atual.titulo,
    descricao: campo(form, "descricao") ?? atual.descricao,
  });
  if (!dados.success) {
    return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const arquivo = await arquivoDoEnvio(form);
  if (arquivo && "error" in arquivo) return NextResponse.json({ error: arquivo.error }, { status: arquivo.status });

  const manual = await store.update(id, {
    titulo: dados.data.titulo,
    descricao: dados.data.descricao,
    arquivo: arquivo
      ? { nomeArquivo: nomeDoArquivo(arquivo.nome, dados.data.titulo), bytes: arquivo.bytes, enviadoPor: me.email, enviadoPorNome: me.name }
      : undefined,
  });
  if (!manual) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ manual });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const me = await administrador();
  if ("erro" in me) return me.erro;
  const { id } = await ctx.params;
  const ok = pareceId(id) ? await getManuaisStore().remove(id) : false;
  if (!ok) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ ok });
}
