import { NextResponse } from "next/server";
import { exigirAdmin, falhaAoGravar, lerCorpo } from "@/lib/assistente/conhecimento-rotas";
import { alterarConhecimentoSchema, resumoDoArquivo } from "@/lib/assistente/conhecimento";
import { getConhecimentoStore } from "@/lib/assistente/conhecimento-store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const NAO_ENCONTRADO = "Arquivo não encontrado.";

/** O arquivo inteiro, com o conteúdo: para editar ou baixar. Só administradores. */
export async function GET(_req: Request, ctx: Ctx) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const arquivo = await getConhecimentoStore().obter((await ctx.params).id);
  if (!arquivo) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ arquivo });
}

/** Corrige o título, a descrição ou o conteúdo, ou liga e desliga o arquivo. Só administradores. */
export async function PATCH(req: Request, ctx: Ctx) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const corpo = await lerCorpo(req);
  if ("error" in corpo) return corpo.error;
  const mudanca = alterarConhecimentoSchema.safeParse(corpo.valor);
  if (!mudanca.success) return NextResponse.json({ error: mudanca.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });

  const gravado = await getConhecimentoStore().alterar((await ctx.params).id, mudanca.data, { email: guarda.me.email, nome: guarda.me.name });
  if (gravado === null) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  if (typeof gravado === "string") return falhaAoGravar(gravado);
  return NextResponse.json({ arquivo: gravado, resumo: resumoDoArquivo(gravado) });
}

/** Exclui o arquivo de vez. Só administradores. */
export async function DELETE(_req: Request, ctx: Ctx) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const excluido = await getConhecimentoStore().excluir((await ctx.params).id);
  if (!excluido) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ ok: true });
}
