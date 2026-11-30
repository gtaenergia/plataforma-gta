import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { temPermissao } from "@/lib/rbac/resolve";
import { getTrackerStore } from "@/lib/tracker/store";
import { createTimeEntrySchema, startTimeEntrySchema } from "@/lib/tracker/types";
import { resolverVinculoMeta } from "@/lib/tracker/vinculo";

export const runtime = "nodejs";

/**
 * Lista lançamentos no intervalo [desde, ate). Por padrão só os do usuário
 * logado — ver horas de outros exige a permissão `tracker.ver_equipe`
 * (admin sempre passa). `usuario=todos` pede a equipe inteira de uma vez.
 */
export async function GET(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const desde = searchParams.get("desde");
  const ate = searchParams.get("ate");
  if (!desde || !ate) return NextResponse.json({ error: "Informe desde e ate." }, { status: 400 });

  const usuarioPedido = searchParams.get("usuario");
  let usuarioEmail: string | undefined = me.email;
  if (usuarioPedido && usuarioPedido !== me.email) {
    if (!(await temPermissao(me, "tracker.ver_equipe"))) {
      return NextResponse.json({ error: "Você não tem permissão para ver horas de outros usuários." }, { status: 403 });
    }
    usuarioEmail = usuarioPedido === "todos" ? undefined : usuarioPedido;
  }

  const entradas = await getTrackerStore().list({ usuarioEmail, desde, ate });
  return NextResponse.json({ entradas });
}

/**
 * Com meta, a tarefa sai da meta — a enviada é ignorada — e cliente e
 * categoria saem da tarefa só quando chegam vazios: a meta avulsa mantém o
 * cliente digitado. Sem meta, o lançamento é gravado como veio (atividade
 * avulsa, como antes).
 */
async function comVinculo<T extends { metaId?: string; tarefaId?: string; cliente: string; categoria: string }>(
  dados: T,
  donoEmail: string,
  inicioIso: string,
): Promise<{ dados: T } | { recusa: NextResponse }> {
  if (!dados.metaId) return { dados: { ...dados, metaId: undefined } };
  const v = await resolverVinculoMeta({ metaId: dados.metaId, donoEmail, inicioIso });
  if ("error" in v) return { recusa: NextResponse.json({ error: v.error }, { status: v.status }) };
  return {
    dados: {
      ...dados,
      metaId: v.metaId,
      tarefaId: v.tarefaId,
      cliente: dados.cliente || v.cliente,
      categoria: dados.categoria || v.categoria,
    },
  };
}

/**
 * Cria um lançamento. Com `fim` no corpo = lançamento manual completo; sem
 * `fim` = inicia um cronômetro (o servidor grava `inicio = agora`).
 * Só pode haver UM cronômetro rodando por usuário — se já houver um, ele é
 * parado automaticamente no exato instante em que este começa (sem lacuna
 * nem sobreposição), o mesmo comportamento do Clockify ao trocar de tarefa.
 * Param-se todos os abertos, não só o mais recente: é o que desfaz o par de
 * cronômetros que dois inícios simultâneos deixariam.
 * O vínculo com a meta é conferido ANTES de parar o anterior: um início
 * recusado não pode deixar a pessoa sem cronômetro nenhum.
 */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }

  const ehManual = typeof body === "object" && body !== null && "fim" in body && Boolean((body as { fim?: unknown }).fim);
  const store = getTrackerStore();

  if (ehManual) {
    const parsed = createTimeEntrySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
    }
    const v = await comVinculo(parsed.data, me.email, parsed.data.inicio);
    if ("recusa" in v) return v.recusa;
    const entrada = await store.create({ ...v.dados, usuarioEmail: me.email });
    return NextResponse.json({ entrada }, { status: 201 });
  }

  const parsed = startTimeEntrySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }
  const agora = new Date().toISOString();
  const v = await comVinculo(parsed.data, me.email, agora);
  if ("recusa" in v) return v.recusa;

  await store.pararRodando(me.email, agora);

  const entrada = await store.create({ ...v.dados, usuarioEmail: me.email, inicio: agora });
  return NextResponse.json({ entrada }, { status: 201 });
}
