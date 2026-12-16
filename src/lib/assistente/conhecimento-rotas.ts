import { NextResponse } from "next/server";
import { requireApi } from "@/lib/rbac/guards";
import type { User } from "@/lib/users/types";
import { MAX_ARQUIVOS_CONHECIMENTO, MAX_CARACTERES_CONHECIMENTO, type ResumoDoConhecimento } from "./conhecimento";
import type { FalhaAoGravar } from "./conhecimento-store";

/**
 * O que as rotas da base de conhecimento têm em comum. Só o administrador lê e
 * edita a base pela tela: o que está nela orienta as respostas da assistente
 * para toda a equipe.
 */

export async function exigirAdmin(): Promise<{ me: User } | { error: NextResponse }> {
  const guarda = await requireApi();
  if ("error" in guarda) return guarda;
  if (guarda.me.role !== "admin") return { error: NextResponse.json({ error: "Sem permissão para esta ação." }, { status: 403 }) };
  return guarda;
}

/** O corpo JSON, com folga para o maior arquivo aceito (o texto em JSON pode crescer com os escapes). */
export async function lerCorpo(req: Request): Promise<{ valor: unknown } | { error: NextResponse }> {
  const texto = await req.text().catch(() => "");
  if (texto.length > MAX_CARACTERES_CONHECIMENTO * 3) {
    return { error: NextResponse.json({ error: "O envio passa do tamanho aceito." }, { status: 413 }) };
  }
  try {
    return { valor: JSON.parse(texto) };
  } catch {
    return { error: NextResponse.json({ error: "Corpo inválido." }, { status: 400 }) };
  }
}

export function falhaAoGravar(falha: FalhaAoGravar | "titulo_repetido"): NextResponse {
  return falha === "limite"
    ? NextResponse.json({ error: `A base já tem ${MAX_ARQUIVOS_CONHECIMENTO} arquivos, o máximo. Exclua ou junte arquivos antes de criar outro.` }, { status: 409 })
    : NextResponse.json({ error: "Já existe um arquivo com esse título. Escolha outro título." }, { status: 409 });
}

/** O nome de quem gravou pelo cadastro atual ("Nome (Desativado)" para quem saiu). */
export function resumoComNome(r: ResumoDoConhecimento, nomes: (email: string) => string | undefined): ResumoDoConhecimento {
  return { ...r, atualizadoPorNome: nomes(r.atualizadoPor) ?? r.atualizadoPorNome };
}
