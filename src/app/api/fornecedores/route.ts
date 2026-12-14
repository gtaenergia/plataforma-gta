import { NextResponse } from "next/server";
import { getFornecedorStore } from "@/lib/fornecedores/store";
import { criarFornecedorSchema } from "@/lib/fornecedores/types";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/**
 * O cadastro de fornecedores é de todos: qualquer pessoa logada consulta,
 * cadastra e corrige — o contato do vendedor é de quem precisa cotar. Só a
 * exclusão é do administrador (ver `[id]/route.ts`).
 */
export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  return NextResponse.json({ fornecedores: await getFornecedorStore().list() });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = criarFornecedorSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: mensagem(parsed.error.issues), issues: parsed.error.flatten() }, { status: 422 });
  }
  const fornecedor = await getFornecedorStore().create({
    ...parsed.data,
    criadoPor: user.email,
    criadoPorNome: user.name || user.email,
  });
  return NextResponse.json({ fornecedor }, { status: 201 });
}

/** A primeira recusa em palavras de gente: "E-mail inválido" diz mais do que "Dados inválidos.". */
function mensagem(issues: { message: string; path: (string | number)[] }[]): string {
  const i = issues[0];
  if (!i) return "Dados inválidos.";
  return i.path[0] === "contatos" && typeof i.path[1] === "number" ? `Contato ${i.path[1] + 1}: ${i.message}.` : `${i.message}.`;
}
