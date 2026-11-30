import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getTrackerStore, LIMPAR, type UpdatePatch } from "@/lib/tracker/store";
import { ordemPreservada, updateTimeEntrySchema } from "@/lib/tracker/types";
import { conferirDiaDaMeta, resolverVinculoMeta } from "@/lib/tracker/vinculo";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Só o dono do lançamento (ou admin, super-usuário) pode editar/excluir. */
function souDonoOuAdmin(entrada: { usuarioEmail: string }, me: { email: string; role: string }): boolean {
  return me.role === "admin" || entrada.usuarioEmail.trim().toLowerCase() === me.email.trim().toLowerCase();
}

/** Instante de um ISO, para comparar sem depender da forma do texto; null = ausente. */
const instante = (iso: string | undefined) => (iso ? new Date(iso).getTime() : null);

/**
 * Duas conferências, em ordem:
 *
 * 1. Mexer nas horas da meta atual — trocá-la, desvinculá-la (`metaId: ""`),
 *    mudar o início ou o fim — exige o dia dela aberto. Descrição, tags,
 *    cliente e categoria continuam editáveis com o dia encerrado.
 * 2. O vínculo resultante é conferido de novo quando muda a meta OU o início:
 *    o início decide o dia, e um lançamento levado para outro dia não pode
 *    continuar preso à meta do dia anterior.
 */
export async function PATCH(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;

  const store = getTrackerStore();
  const atual = await store.get(id);
  if (!atual) return NextResponse.json({ error: "Lançamento não encontrado." }, { status: 404 });
  if (!souDonoOuAdmin(atual, me)) return NextResponse.json({ error: "Sem permissão para editar este lançamento." }, { status: 403 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = updateTimeEntrySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }

  // A ordem é conferida no ESTADO RESULTANTE, não só no patch — ver
  // `ordemPreservada`. Vale para qualquer cliente, não só para o formulário.
  if (!ordemPreservada(atual, parsed.data)) {
    return NextResponse.json({ error: "O fim precisa ser depois do início." }, { status: 422 });
  }

  const patch: UpdatePatch = { ...parsed.data };
  const metaAntes = atual.metaId ?? "";
  const metaDepois = patch.metaId ?? metaAntes;
  const mudouMeta = metaDepois !== metaAntes;
  const mudouInicio = patch.inicio !== undefined && instante(patch.inicio) !== instante(atual.inicio);
  const mudouFim = patch.fim !== undefined && instante(patch.fim) !== instante(atual.fim);

  if (metaAntes && (mudouMeta || mudouInicio || mudouFim)) {
    const recusa = await conferirDiaDaMeta(metaAntes, mudouMeta ? "desvincular" : "alterar");
    if (recusa) return NextResponse.json({ error: recusa.error }, { status: recusa.status });
  }
  if (metaDepois && (mudouMeta || mudouInicio)) {
    // O dono é o do LANÇAMENTO, não quem edita: o administrador corrige o
    // lançamento de outra pessoa com uma meta dela, nunca com uma dele.
    // Com a mesma meta, a cancelada não barra: só o horário das horas que ela
    // já tinha está sendo corrigido.
    const v = await resolverVinculoMeta({
      metaId: metaDepois, donoEmail: atual.usuarioEmail, inicioIso: patch.inicio ?? atual.inicio, jaVinculada: !mudouMeta,
    });
    if ("error" in v) return NextResponse.json({ error: v.error }, { status: v.status });
    patch.metaId = v.metaId;
    patch.tarefaId = v.tarefaId ?? LIMPAR;
    // Cliente e categoria saem da tarefa só quando chegam vazios. Se a tarefa
    // muda, o que o corpo não trouxe conta como vazio: o gravado era o da
    // tarefa ANTERIOR, e mantê-lo lançaria as horas de um cliente em outro.
    const trocouTarefa = (v.tarefaId ?? "") !== (atual.tarefaId ?? "");
    const vigente = (enviado: string | undefined, gravado: string) => enviado ?? (trocouTarefa ? "" : gravado);
    if (!vigente(patch.cliente, atual.cliente)) patch.cliente = v.cliente;
    if (!vigente(patch.categoria, atual.categoria)) patch.categoria = v.categoria;
  } else if (metaDepois) {
    // Vínculo intacto: a tarefa continua a da meta, mesmo que a tela mande
    // outra — o formulário de edição envia a tarefa em todo salvamento.
    delete patch.tarefaId;
  }

  const entrada = await store.update(id, patch);
  return NextResponse.json({ entrada });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;

  const store = getTrackerStore();
  const atual = await store.get(id);
  if (!atual) return NextResponse.json({ error: "Lançamento não encontrado." }, { status: 404 });
  if (!souDonoOuAdmin(atual, me)) return NextResponse.json({ error: "Sem permissão para excluir este lançamento." }, { status: 403 });
  // Excluir tira as horas da meta como desvincular tiraria — mesma regra do PATCH.
  if (atual.metaId) {
    const recusa = await conferirDiaDaMeta(atual.metaId, "alterar");
    if (recusa) return NextResponse.json({ error: recusa.error }, { status: recusa.status });
  }

  const ok = await store.remove(id);
  return NextResponse.json({ ok });
}
