import { NextResponse } from "next/server";
import { campo } from "@/lib/ajuda/envio";
import { canonizarCategoria, categoriasDe, dadosDoDocumentoSchema, nomeDoArquivo } from "@/lib/documentos/arquivos";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { arquivoDoEnvio, pareceId } from "@/lib/documentos/envio";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const NAO_ENCONTRADO = "Documento não encontrado.";

/**
 * Corrige o título, a categoria ou a descrição e, se vier um arquivo, troca o
 * arquivo — é como entra a versão nova de um modelo, sem mudar o lugar dele na
 * lista. Qualquer pessoa autenticada.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getDocumentosStore();
  const atual = pareceId(id) ? await store.get(id) : null;
  if (!atual) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido (esperado multipart/form-data)." }, { status: 400 });
  }
  const dados = dadosDoDocumentoSchema.safeParse({
    titulo: campo(form, "titulo") ?? atual.titulo,
    descricao: campo(form, "descricao") ?? atual.descricao,
    categoria: campo(form, "categoria") ?? atual.categoria,
  });
  if (!dados.success) {
    return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const arquivo = await arquivoDoEnvio(form);
  if (arquivo && "error" in arquivo) return NextResponse.json({ error: arquivo.error }, { status: arquivo.status });

  // A própria categoria fica de fora da comparação: corrigir "apresentacoes" para "Apresentações" tem de valer.
  const outras = categoriasDe((await store.list()).filter((d) => d.id !== id));
  const documento = await store.update(id, {
    titulo: dados.data.titulo,
    descricao: dados.data.descricao,
    categoria: canonizarCategoria(dados.data.categoria, outras),
    arquivo: arquivo
      ? {
          nomeArquivo: nomeDoArquivo(arquivo.nome, dados.data.titulo, arquivo.extensao),
          bytes: arquivo.bytes,
          enviadoPor: me.email,
          enviadoPorNome: me.name,
        }
      : undefined,
  });
  if (!documento) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ documento });
}

/** Exclui o documento. Só administrador. */
export async function DELETE(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (me.role !== "admin") return NextResponse.json({ error: "Só administradores excluem documentos." }, { status: 403 });
  const { id } = await ctx.params;
  const ok = pareceId(id) ? await getDocumentosStore().remove(id) : false;
  if (!ok) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ ok });
}
