import { NextResponse } from "next/server";
import { somarDias } from "@/lib/capacidade/datas";
import { getExpedienteStore } from "@/lib/expediente/store";
import { ehYmdReal } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { temPermissao } from "@/lib/rbac/resolve";

export const runtime = "nodejs";

/** Teto do período pedido: uma semana é o uso normal, um mês e pouco o máximo útil. */
const MAX_DIAS = 62;

/** Janela usada para descobrir quem participa do Expediente (as linhas do painel). */
const JANELA_PARTICIPANTES_DIAS = 28;

/**
 * Metas, encerramentos e envios de planejamento no intervalo de dias
 * [desde, ate) — o planejamento entra pela segunda-feira da semana —, e as
 * alterações no planejamento com o dia de origem ou o de destino no período:
 * a meta que saiu da semana não está mais em `metas`, e é o registro que diz
 * para onde ela foi.
 *
 * Por padrão só os do usuário logado. Ver os de outra pessoa exige a mesma
 * permissão que ver as horas dela, `tracker.ver_equipe`: quem acompanha as
 * horas da equipe é quem acompanha as metas. `usuario=todos` pede a equipe
 * inteira e devolve também quem participa.
 *
 * As metas incluem a de vários dias que começou antes do período e ainda está
 * nele (`emAndamento`). A jornada não é mais devolvida: desde 12/2026 o
 * Expediente não deduz jornada de trabalho.
 */
export async function GET(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  const { searchParams } = new URL(req.url);
  const desde = searchParams.get("desde");
  const ate = searchParams.get("ate");
  if (!ehYmdReal(desde) || !ehYmdReal(ate) || ate <= desde) {
    return NextResponse.json({ error: "Informe desde e ate como datas válidas (yyyy-mm-dd)." }, { status: 400 });
  }
  if (somarDias(desde, MAX_DIAS) < ate) {
    return NextResponse.json({ error: `O período pode ter no máximo ${MAX_DIAS} dias.` }, { status: 400 });
  }

  const usuarioPedido = searchParams.get("usuario");
  let usuarioEmail: string | undefined = me.email;
  if (usuarioPedido && usuarioPedido !== me.email) {
    if (!(await temPermissao(me, "tracker.ver_equipe"))) {
      return NextResponse.json({ error: "Você não tem permissão para ver o expediente de outros usuários." }, { status: 403 });
    }
    usuarioEmail = usuarioPedido === "todos" ? undefined : usuarioPedido;
  }

  const store = getExpedienteStore();
  const [metas, dias, semanas, alteracoes] = await Promise.all([
    store.listMetas({ usuarioEmail, desde, ate, emAndamento: true }),
    store.listDias({ usuarioEmail, desde, ate }),
    store.listSemanas({ usuarioEmail, desde, ate }),
    store.listAlteracoes({ usuarioEmail, desde, ate }),
  ]);

  const emails = usuarioEmail
    ? [usuarioEmail]
    : [...new Set([...(await store.participantes(somarDias(desde, -JANELA_PARTICIPANTES_DIAS))), ...metas.map((m) => m.usuarioEmail)])].sort();

  return NextResponse.json({ metas, dias, semanas, alteracoes, participantes: emails });
}
