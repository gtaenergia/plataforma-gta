import { NextResponse } from "next/server";
import { getFornecedorStore } from "@/lib/fornecedores/store";
import { atualizarFornecedorSchema } from "@/lib/fornecedores/types";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

const NAO_ENCONTRADO = "Fornecedor não encontrado.";

export async function PATCH(req: Request, ctx: Ctx) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  if (!pareceId(id)) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = atualizarFornecedorSchema.safeParse(body);
  if (!parsed.success) {
    const i = parsed.error.issues[0];
    const error = !i
      ? "Dados inválidos."
      : i.path[0] === "contatos" && typeof i.path[1] === "number" ? `Contato ${i.path[1] + 1}: ${i.message}.` : `${i.message}.`;
    return NextResponse.json({ error, issues: parsed.error.flatten() }, { status: 422 });
  }
  const fornecedor = await getFornecedorStore().update(id, parsed.data);
  if (!fornecedor) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ fornecedor });
}

/**
 * Excluir apaga os contatos e o passo a passo de cotação de uma vez, e não tem
 * volta: fica com o administrador. Quem não é, corrige ou anota em Observações
 * que o fornecedor não atende mais.
 */
export async function DELETE(_req: Request, ctx: Ctx) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (user.role !== "admin") {
    return NextResponse.json({ error: "Só um administrador pode excluir um fornecedor." }, { status: 403 });
  }
  const { id } = await ctx.params;
  const ok = pareceId(id) ? await getFornecedorStore().remove(id) : false;
  if (!ok) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  return NextResponse.json({ ok: true });
}
