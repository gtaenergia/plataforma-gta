import { NextResponse } from "next/server";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { copiaTrabalhada, diaEmSaoPaulo, limitesDoDia, RECUSA_EXCLUIR_META_COM_HORAS, RECUSA_EXCLUIR_META_DO_PLANO, metaProtegida, segundaDe } from "@/lib/expediente/regras";
import { hojeEmSaoPaulo, origensDaMeta, sincronizarReferencia } from "@/lib/expediente/referencia";
import { getExpedienteStore, type ExpedienteStore } from "@/lib/expediente/store";
import { estaEncerrado, fimDaMeta, updateMetaSchema, type Meta } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { getTrackerStore } from "@/lib/tracker/store";
import { levarHorasParaTarefa } from "@/lib/tracker/vinculo";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/**
 * Só o DONO edita ou exclui a meta — nem o administrador, ao contrário dos
 * lançamentos de horas. A meta e o "Realizado" são a declaração da própria
 * pessoa sobre o dia dela; um relatório que outro pode reescrever deixa de
 * servir de relatório.
 */
function ehDono(meta: Pick<Meta, "usuarioEmail">, email: string): boolean {
  return meta.usuarioEmail.trim().toLowerCase() === email.trim().toLowerCase();
}

async function carregar(
  ctx: Ctx,
  verbo: "editar" | "excluir",
): Promise<{ erro: NextResponse } | { store: ExpedienteStore; meta: Meta }> {
  const me = await getCurrentUser();
  if (!me) return { erro: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) };
  const { id } = await ctx.params;
  if (!pareceId(id)) return { erro: NextResponse.json({ error: "Meta não encontrada." }, { status: 404 }) };

  const store = getExpedienteStore();
  const meta = await store.getMeta(id);
  if (!meta) return { erro: NextResponse.json({ error: "Meta não encontrada." }, { status: 404 }) };
  if (!ehDono(meta, me.email)) {
    return { erro: NextResponse.json({ error: `Somente o responsável pela meta pode ${verbo}.` }, { status: 403 }) };
  }
  // Na meta de vários dias vale o último dia: é nele que o resultado fica registrado.
  if (estaEncerrado(await store.getDia(meta.usuarioEmail, fimDaMeta(meta)))) {
    return {
      erro: NextResponse.json({ error: "Este dia já foi encerrado. Reabra o expediente para alterar as metas." }, { status: 409 }),
    };
  }
  return { store, meta };
}

export async function PATCH(req: Request, ctx: Ctx) {
  const r = await carregar(ctx, "editar");
  if ("erro" in r) return r.erro;
  // A cancelada fica como foi registrada: editar o texto ou o "Realizado" dela
  // reescreveria o que o registro de alterações diz que saiu do plano.
  if (r.meta.status === "cancelada") {
    return NextResponse.json({ error: "Reative a meta para alterá-la." }, { status: 409 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = updateMetaSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }

  const trocaTarefa = parsed.data.tarefaId !== undefined && parsed.data.tarefaId !== r.meta.tarefaId;

  // O período: "" ou o próprio dia = um dia só. O novo último dia não pode
  // estar encerrado, e o período não pode deixar de fora dia com horas na meta.
  const patch = { ...parsed.data };
  if (patch.diaFim !== undefined) {
    const novoFim = patch.diaFim && patch.diaFim !== r.meta.dia ? patch.diaFim : "";
    if (novoFim && novoFim < r.meta.dia) {
      return NextResponse.json({ error: `O último dia da meta não pode ser antes de ${fmtDiaMes(r.meta.dia)}.` }, { status: 422 });
    }
    const fimNovo = novoFim || r.meta.dia;
    if (fimNovo !== fimDaMeta(r.meta) && estaEncerrado(await r.store.getDia(r.meta.usuarioEmail, fimNovo))) {
      return NextResponse.json({ error: `O dia ${fmtDiaMes(fimNovo)} já foi encerrado. Escolha outro último dia.` }, { status: 409 });
    }
    if (fimNovo < fimDaMeta(r.meta)) {
      const desde = limitesDoDia(somarDias(fimNovo, 1)).desde;
      const ate = limitesDoDia(fimDaMeta(r.meta)).ate;
      const fora = (await getTrackerStore().list({ usuarioEmail: r.meta.usuarioEmail, desde, ate }))
        .filter((e) => e.metaId === r.meta.id)
        .map((e) => diaEmSaoPaulo(e.inicio))
        .filter((d) => d > fimNovo)
        .sort()[0];
      if (fora) {
        return NextResponse.json(
          { error: `Esta meta tem horas apontadas em ${fmtDiaMes(fora)}. O último dia não pode ser antes disso.` },
          { status: 409 },
        );
      }
    }
    patch.diaFim = novoFim;
  }

  // Os lançamentos ligados à meta levam a tarefa dela (ver `resolverVinculoMeta`):
  // trocada a tarefa, as horas já apontadas vão junto. Antes da meta, para que
  // uma falha no meio deixe a troca por refazer — e não a meta com a tarefa nova
  // e parte das horas ainda na antiga, sem nada que mande corrigir.
  const lancamentosAtualizados = trocaTarefa ? await levarHorasParaTarefa(r.meta, parsed.data.tarefaId ?? "") : 0;

  const meta = await r.store.updateMeta(r.meta.id, patch);
  // A referência guarda a descrição e a tarefa planejadas; o status não entra nela.
  if (parsed.data.descricao !== undefined || parsed.data.tarefaId !== undefined) {
    await sincronizarReferencia(r.store, r.meta.usuarioEmail, r.meta.dia, hojeEmSaoPaulo());
  }
  return NextResponse.json({ meta, lancamentosAtualizados });
}

/**
 * A meta protegida (ver `metaProtegida`) não é excluída — só cancelada, com
 * motivo. A do planejamento fixo (inclusive a cópia reprogramada de uma meta
 * dele) sumiria sem rastro; a que tem horas, inclusive
 * com o cronômetro correndo nela, deixaria as horas ligadas a uma meta que não
 * existe. Dentro da janela de montagem a exclusão é livre, e a referência é
 * refeita sem a meta.
 */
export async function DELETE(_req: Request, ctx: Ctx) {
  const r = await carregar(ctx, "excluir");
  if ("erro" in r) return r.erro;
  const hoje = hojeEmSaoPaulo();
  const [plano, origens, comHoras] = await Promise.all([
    r.store.getSemana(r.meta.usuarioEmail, segundaDe(r.meta.dia)),
    origensDaMeta(r.store, r.meta),
    getTrackerStore().metasComHoras([r.meta.id]),
  ]);
  const alteracoes = await r.store.listAlteracoesDasMetas([r.meta.id, ...origens]);
  const protecao = metaProtegida(r.meta, plano, hoje, alteracoes, comHoras.size > 0, origens);
  if (protecao) {
    const error = protecao === "planejamento" ? RECUSA_EXCLUIR_META_DO_PLANO : RECUSA_EXCLUIR_META_COM_HORAS;
    return NextResponse.json({ error }, { status: 409 });
  }
  // A meta reprogramada tem cópia em outro dia, e o reencerramento acha as
  // cópias pela origem: excluída a origem, a cópia ficaria órfã para sempre.
  // A cópia intacta sai junto; a já trabalhada (classificada, com horas ou com
  // registro de alteração) impede a exclusão — a régua é a do encerramento.
  const copias = await r.store.listCopias([r.meta.id]);
  if (copias.length > 0) {
    const ids = copias.map((c) => c.id);
    const [horasCopias, registrosCopias] = await Promise.all([
      getTrackerStore().metasComHoras(ids),
      r.store.listAlteracoesDasMetas(ids),
    ]);
    const trabalhadas = new Set([...horasCopias, ...registrosCopias.map((a) => a.metaId)]);
    const trabalhada = copias.find((c) => copiaTrabalhada(c, trabalhadas));
    if (trabalhada) {
      const dm = `${trabalhada.dia.slice(8, 10)}/${trabalhada.dia.slice(5, 7)}`;
      return NextResponse.json(
        { error: `Esta meta foi reprogramada para ${dm}, e a meta desse dia já foi trabalhada: excluí-la deixaria aquela sem origem.` },
        { status: 409 },
      );
    }
    for (const c of copias) await r.store.removeMeta(c.id);
  }
  const ok = await r.store.removeMeta(r.meta.id);
  for (const d of new Set([r.meta.dia, ...copias.map((c) => c.dia)])) {
    await sincronizarReferencia(r.store, r.meta.usuarioEmail, d, hoje);
  }
  return NextResponse.json({ ok, copiasRemovidas: copias.length });
}
