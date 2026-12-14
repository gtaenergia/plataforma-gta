import { NextResponse } from "next/server";
import { arquivoDoEnvio, campo } from "@/lib/ajuda/envio";
import { dadosDoManualSchema, nomeDoArquivo } from "@/lib/ajuda/manuais";
import { getManuaisStore } from "@/lib/ajuda/manuais-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/** Os manuais disponíveis para baixar. Qualquer pessoa autenticada os vê. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  return NextResponse.json({ manuais: await getManuaisStore().list() });
}

/** Envia um manual novo (título, descrição e o PDF). Só administrador. */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (me.role !== "admin") return NextResponse.json({ error: "Só administradores enviam manuais." }, { status: 403 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido (esperado multipart/form-data)." }, { status: 400 });
  }
  const dados = dadosDoManualSchema.safeParse({ titulo: campo(form, "titulo") ?? "", descricao: campo(form, "descricao") ?? "" });
  if (!dados.success) {
    return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const arquivo = await arquivoDoEnvio(form);
  if (!arquivo) return NextResponse.json({ error: "Escolha o arquivo PDF do manual." }, { status: 422 });
  if ("error" in arquivo) return NextResponse.json({ error: arquivo.error }, { status: arquivo.status });

  const manual = await getManuaisStore().create({
    titulo: dados.data.titulo,
    descricao: dados.data.descricao,
    nomeArquivo: nomeDoArquivo(arquivo.nome, dados.data.titulo),
    bytes: arquivo.bytes,
    enviadoPor: me.email,
    enviadoPorNome: me.name,
  });
  return NextResponse.json({ manual }, { status: 201 });
}
