import { NextResponse } from "next/server";
import { campo } from "@/lib/ajuda/envio";
import { canonizarCategoria, categoriasDe, dadosDoDocumentoSchema, nomeDoArquivo } from "@/lib/documentos/arquivos";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { arquivoDoEnvio, pareceId } from "@/lib/documentos/envio";
import { getCurrentUser } from "@/lib/session";
import { agendarLeituras, enfileirarDocumento } from "@/lib/documentos/leitura-para-assistente";
import { getLeiturasStore } from "@/lib/documentos/leituras-store";

export const runtime = "nodejs";
// O arquivo trocado é lido de novo para a assistente depois da resposta (`after()`), no tempo desta função.
export const maxDuration = 300;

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
  if (arquivo) {
    // Arquivo novo: a assistente passa a ler a versão nova (a leitura da anterior para na hora).
    try {
      await enfileirarDocumento(id, arquivo.bytes);
      agendarLeituras({ origem: new URL(req.url).origin, conferir: false });
    } catch (e) {
      console.error("Documentos: o arquivo trocado não entrou na fila da leitura —", e);
      // Sem a fila, a assistente seguiria com o texto do arquivo anterior. Sem a leitura, a próxima conferência põe o documento na fila, do zero.
      await getLeiturasStore()
        .remover(id)
        .catch((erro) => console.error("Documentos: a leitura do arquivo anterior não foi retirada —", erro));
    }
  }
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
  // Sai da assistente junto. Se esta remoção falhar, a próxima conferência da fila tira a leitura órfã,
  // e a assistente já não a vê: ela só lista leituras de documentos que existem.
  await getLeiturasStore()
    .remover(id)
    .catch((e) => console.error("Documentos: a leitura do documento excluído não saiu —", e));
  return NextResponse.json({ ok });
}
