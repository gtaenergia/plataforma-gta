import { NextResponse } from "next/server";
import { diasEntre, fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { RECUSA_CANCELAR_COM_CRONOMETRO, estaNoPlano, segundaDe } from "@/lib/expediente/regras";
import { hojeEmSaoPaulo, origensDaMeta, sincronizarReferencia } from "@/lib/expediente/referencia";
import { getExpedienteStore, type NovaAlteracao, type PatchMeta } from "@/lib/expediente/store";
import { alteracaoMetaSchema, ehVariosDias, estaEncerrado, fimDaMeta } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { getTrackerStore } from "@/lib/tracker/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const recusa = (status: number, error: string) => NextResponse.json({ error }, { status });

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/**
 * Mudar a meta de dia, cancelá-la ou reativá-la.
 *
 * Cada chamada grava a meta e uma linha do registro de alterações de uma vez,
 * com ou sem referência — é o que quem acompanha vê no painel. O motivo é texto
 * livre e opcional (decisão de 12/2026: sem lista de motivos e sem exigir
 * motivo); chega em `detalhe`. Sem aviso e sem aprovação: a alteração aparece
 * no painel na hora e entra no aviso de encerramento do dia.
 *
 * Só o dono, com o dia da meta aberto — na meta de vários dias, o último, como
 * na edição.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return recusa(401, "Não autenticado.");
  const { id } = await ctx.params;

  const store = getExpedienteStore();
  const meta = pareceId(id) ? await store.getMeta(id) : null;
  if (!meta) return recusa(404, "Meta não encontrada.");
  if (meta.usuarioEmail.trim().toLowerCase() !== me.email.trim().toLowerCase()) {
    return recusa(403, "Somente o responsável pela meta pode alterá-la.");
  }
  if (estaEncerrado(await store.getDia(meta.usuarioEmail, fimDaMeta(meta)))) {
    return recusa(409, "Este dia já foi encerrado. Reabra o expediente para alterar as metas.");
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return recusa(400, "Corpo inválido.");
  }
  const parsed = alteracaoMetaSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }
  const entrada = parsed.data;

  const hoje = hojeEmSaoPaulo();
  // A cópia reprogramada de uma meta do plano também está nele: os registros da
  // cadeia de origem entram na conta.
  const [plano, origens] = await Promise.all([store.getSemana(meta.usuarioEmail, segundaDe(meta.dia)), origensDaMeta(store, meta)]);
  const registros = await store.listAlteracoesDasMetas([meta.id, ...origens]);
  const noPlano = estaNoPlano(meta, plano, hoje, registros, origens);
  const base = { usuarioEmail: meta.usuarioEmail, metaId: meta.id, diaDe: meta.dia, descricao: meta.descricao, noPlano };

  let patch: PatchMeta;
  let registro: NovaAlteracao;
  if (entrada.acao === "reativar") {
    if (meta.status !== "cancelada") return recusa(409, "Somente metas canceladas podem ser reativadas.");
    // A meta volta como estava antes do cancelamento; o motivo e o detalhe
    // continuam no registro, que é o histórico.
    patch = { status: "pendente", motivo: "", observacao: "" };
    registro = { ...base, tipo: "reativacao", diaPara: "", motivo: "", detalhe: "" };
  } else {
    // A meta já classificada tem desfecho: mudar de dia ou cancelar reescreveria o resultado.
    if (meta.status !== "pendente") return recusa(409, "Somente metas pendentes podem mudar de dia ou ser canceladas.");

    if (entrada.acao === "cancelar") {
      if ((await getTrackerStore().getRodando(meta.usuarioEmail))?.metaId === meta.id) {
        return recusa(409, RECUSA_CANCELAR_COM_CRONOMETRO);
      }
      patch = { status: "cancelada", motivo: entrada.motivo, observacao: entrada.detalhe };
      registro = { ...base, tipo: "cancelamento", diaPara: "", motivo: entrada.motivo, detalhe: entrada.detalhe };
    } else {
      const novoDia = entrada.dia;
      if (novoDia < hoje) return recusa(422, "A nova data não pode ser anterior a hoje.");
      // O dia que passou fica registrado como foi; para seguir com a meta em
      // outros dias, estende-se o período dela.
      if (meta.dia < hoje) {
        return recusa(409, "Metas de dias que já passaram não mudam de dia. Para continuar a meta em outros dias, estenda o período dela.");
      }
      if (novoDia === meta.dia) return recusa(422, "Escolha uma data diferente da atual.");
      // A meta de vários dias muda inteira: o período anda junto, com a mesma duração.
      const novoFim = ehVariosDias(meta) ? somarDias(fimDaMeta(meta), diasEntre(meta.dia, novoDia)) : "";
      for (const d of novoFim ? [novoDia, novoFim] : [novoDia]) {
        if (estaEncerrado(await store.getDia(meta.usuarioEmail, d))) {
          return recusa(409, `O dia ${fmtDiaMes(d)} já foi encerrado. Escolha outra data.`);
        }
      }
      // As horas pertencem ao dia em que foram trabalhadas (o vínculo é pelo
      // início): levada a outro dia, a meta separaria as horas do dia delas.
      if ((await getTrackerStore().metasComHoras([meta.id])).size > 0) {
        return recusa(409, "Esta meta já tem horas apontadas e não muda de dia. Para continuar em outros dias, estenda o período dela.");
      }

      // Para o fim do dia de destino: as metas que já estavam lá foram
      // ordenadas por quem as planejou, e a que chega não fura a fila.
      const doDestino = await store.listMetas({ usuarioEmail: meta.usuarioEmail, desde: novoDia, ate: somarDias(novoDia, 1) });
      patch = { dia: novoDia, ...(novoFim ? { diaFim: novoFim } : {}), ordem: Math.max(0, ...doDestino.map((m) => m.ordem)) + 1 };
      registro = { ...base, tipo: "mudanca_dia", diaPara: novoDia, motivo: entrada.motivo, detalhe: entrada.detalhe };
    }
  }

  const resultado = await store.aplicarAlteracao(meta.id, patch, registro);
  if (!resultado) return recusa(404, "Meta não encontrada.");

  // Em montagem, a referência acompanha: a cancelada sai dela, a reativada
  // volta, e a meta movida muda de dia — ou de semana.
  await sincronizarReferencia(store, meta.usuarioEmail, meta.dia, hoje);
  if (patch.dia && segundaDe(patch.dia) !== segundaDe(meta.dia)) {
    await sincronizarReferencia(store, meta.usuarioEmail, patch.dia, hoje);
  }
  return NextResponse.json(resultado);
}
