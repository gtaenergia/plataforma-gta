import { NextResponse } from "next/server";
import { campo } from "@/lib/ajuda/envio";
import { canonizarCategoria, categoriasDe, dadosDoDocumentoSchema, nomeDoArquivo } from "@/lib/documentos/arquivos";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { arquivoDoEnvio } from "@/lib/documentos/envio";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { getCurrentUser } from "@/lib/session";
import { garantirManuaisMovidos } from "@/lib/documentos/manuais-da-ajuda";
import { agendarLeituras, enfileirarDocumento } from "@/lib/documentos/leitura-para-assistente";

export const runtime = "nodejs";
// A leitura do documento para a assistente continua depois da resposta (`after()`), no tempo desta função.
export const maxDuration = 300;

/** Os modelos e documentos internos. Qualquer pessoa autenticada os vê. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  // Os manuais do antigo painel Ajuda entram aqui (ver `manuais-da-ajuda.ts`).
  await garantirManuaisMovidos();
  const [documentos, nomes] = await Promise.all([getDocumentosStore().list(), nomesDaEquipe()]);
  return NextResponse.json({ documentos: documentos.map((d) => ({ ...d, enviadoPorNome: nomes(d.enviadoPor) ?? d.enviadoPorNome })) });
}

/** Envia um documento novo (título, categoria, descrição e o arquivo). Qualquer pessoa autenticada. */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido (esperado multipart/form-data)." }, { status: 400 });
  }
  const dados = dadosDoDocumentoSchema.safeParse({
    titulo: campo(form, "titulo") ?? "",
    descricao: campo(form, "descricao") ?? "",
    categoria: campo(form, "categoria") ?? "",
  });
  if (!dados.success) {
    return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const arquivo = await arquivoDoEnvio(form);
  if (!arquivo) return NextResponse.json({ error: "Escolha o arquivo do documento." }, { status: 422 });
  if ("error" in arquivo) return NextResponse.json({ error: arquivo.error }, { status: arquivo.status });

  const store = getDocumentosStore();
  const documento = await store.create({
    titulo: dados.data.titulo,
    descricao: dados.data.descricao,
    categoria: canonizarCategoria(dados.data.categoria, categoriasDe(await store.list())),
    nomeArquivo: nomeDoArquivo(arquivo.nome, dados.data.titulo, arquivo.extensao),
    bytes: arquivo.bytes,
    enviadoPor: me.email,
    enviadoPorNome: me.name,
  });
  // O conteúdo vai para a assistente (ver `lib/documentos/na-assistente.ts`). Falha aqui não desfaz o envio:
  // o documento sem leitura entra na fila na próxima conferência.
  try {
    await enfileirarDocumento(documento.id, arquivo.bytes);
    agendarLeituras({ origem: new URL(req.url).origin, conferir: false });
  } catch (e) {
    console.error("Documentos: o documento novo não entrou na fila da leitura —", e);
  }
  return NextResponse.json({ documento }, { status: 201 });
}
