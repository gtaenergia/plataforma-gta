import { NextResponse } from "next/server";
import { exigirAdmin, falhaAoGravar, lerCorpo, resumoComNome } from "@/lib/assistente/conhecimento-rotas";
import { novoConhecimentoSchema, resumoDoArquivo } from "@/lib/assistente/conhecimento";
import { getConhecimentoStore } from "@/lib/assistente/conhecimento-store";
import { nomesDaEquipe } from "@/lib/users/diretorio";

export const runtime = "nodejs";

/** Os arquivos da base de conhecimento da assistente, sem o conteúdo. Só administradores. */
export async function GET() {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const [arquivos, nomes] = await Promise.all([getConhecimentoStore().listar(), nomesDaEquipe()]);
  return NextResponse.json({ arquivos: arquivos.map((a) => resumoComNome(a, nomes)) });
}

/** Um arquivo novo. Só administradores. */
export async function POST(req: Request) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const corpo = await lerCorpo(req);
  if ("error" in corpo) return corpo.error;
  const dados = novoConhecimentoSchema.safeParse(corpo.valor);
  if (!dados.success) return NextResponse.json({ error: dados.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });

  const gravado = await getConhecimentoStore().criar(dados.data, { email: guarda.me.email, nome: guarda.me.name });
  if (typeof gravado === "string") return falhaAoGravar(gravado);
  return NextResponse.json({ arquivo: gravado, resumo: resumoDoArquivo(gravado) }, { status: 201 });
}
