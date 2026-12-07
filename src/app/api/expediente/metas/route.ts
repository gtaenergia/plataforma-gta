import { NextResponse } from "next/server";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { hojeEmSaoPaulo, sincronizarReferencia } from "@/lib/expediente/referencia";
import { getExpedienteStore } from "@/lib/expediente/store";
import { createMetaSchema, estaEncerrado } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/**
 * Cria uma meta do usuário logado. O dia pode ser hoje, um dia futuro
 * (planejar a semana) ou um dia passado ainda aberto (encerrar um dia
 * esquecido) — só não pode estar encerrado. Com `diaFim`, a meta dura do dia
 * ao `diaFim`, inclusive.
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
  const parsed = createMetaSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }
  const { dia, descricao, tarefaId } = parsed.data;
  const diaFim = parsed.data.diaFim && parsed.data.diaFim !== dia ? parsed.data.diaFim : "";
  if (diaFim && diaFim < dia) {
    return NextResponse.json({ error: `O último dia da meta não pode ser antes de ${fmtDiaMes(dia)}.` }, { status: 422 });
  }

  const store = getExpedienteStore();
  if (estaEncerrado(await store.getDia(me.email, dia))) {
    return NextResponse.json({ error: "Este dia já foi encerrado. Reabra o expediente para incluir metas." }, { status: 409 });
  }

  // Depois da última do dia. As herdadas por reprogramação ficam com ordem 0,
  // no topo; as novas começam em 1.
  const doDia = await store.listMetas({ usuarioEmail: me.email, desde: dia, ate: somarDias(dia, 1) });
  const ordem = Math.max(0, ...doDia.map((m) => m.ordem)) + 1;

  const meta = await store.createMeta({
    usuarioEmail: me.email,
    dia,
    diaFim,
    ordem,
    descricao,
    tarefaId,
    status: "pendente",
    observacao: "",
    motivo: "",
    planoAcao: "",
    encaminhamento: "",
    reprogramadaPara: "",
    origemId: "",
    reprogramadaDe: "",
    reprogramacoes: 0,
  });
  // Com a semana em montagem, a meta nova entra no planejado; depois, ela é a
  // "Não planejada", reconhecida sem pergunta a mais.
  await sincronizarReferencia(store, me.email, dia, hojeEmSaoPaulo());
  return NextResponse.json({ meta }, { status: 201 });
}
