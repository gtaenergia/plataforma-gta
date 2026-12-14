import { NextResponse } from "next/server";
import { podeExcluirRelatorio, podeVerRelatorio } from "@/lib/expediente/relatorios-gerados";
import { getRelatoriosStore } from "@/lib/expediente/relatorios-store";
import { temPermissao } from "@/lib/rbac/resolve";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

const NAO_ENCONTRADO = "Relatório não encontrado.";

/** O relatório inteiro, com o modelo: é o que a tela usa para redesenhar o PDF. */
export async function GET(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const relatorio = pareceId(id) ? await getRelatoriosStore().get(id) : null;
  // O que a pessoa não pode ver responde como o que não existe: o id não confirma nada.
  if (!relatorio || !podeVerRelatorio(relatorio, { email: me.email, podeVerEquipe: await temPermissao(me, "tracker.ver_equipe") })) {
    return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  }
  return NextResponse.json({ relatorio });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getRelatoriosStore();
  const relatorio = pareceId(id) ? await store.get(id) : null;
  if (!relatorio || !podeVerRelatorio(relatorio, { email: me.email, podeVerEquipe: await temPermissao(me, "tracker.ver_equipe") })) {
    return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  }
  if (!podeExcluirRelatorio(relatorio, { email: me.email, admin: me.role === "admin" })) {
    return NextResponse.json({ error: "Só quem gerou o relatório, ou um administrador, pode excluí-lo." }, { status: 403 });
  }
  return NextResponse.json({ ok: await store.remove(id) });
}
