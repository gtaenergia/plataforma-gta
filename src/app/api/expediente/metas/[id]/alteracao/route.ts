import { NextResponse } from "next/server";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { RECUSA_CANCELAR_COM_CRONOMETRO, diaPlanejado, estaNoPlano, segundaDe } from "@/lib/expediente/regras";
import { hojeEmSaoPaulo, origensDaMeta, sincronizarReferencia } from "@/lib/expediente/referencia";
import { getExpedienteStore, type NovaAlteracao, type PatchMeta } from "@/lib/expediente/store";
import { alteracaoMetaSchema, estaEncerrado, motivoExigeDetalhe } from "@/lib/expediente/types";
import { getCurrentUser } from "@/lib/session";
import { getTrackerStore } from "@/lib/tracker/store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

const recusa = (status: number, error: string) => NextResponse.json({ error }, { status });

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/**
 * Mudar a meta de dia, cancelá-la ou reativá-la — as alterações por força maior.
 *
 * Mudar o plano continua permitido, porque força maior acontece; o que muda é
 * que nada do que estava no plano some sem deixar o motivo registrado. Cada
 * chamada grava a meta e uma linha do registro de alterações de uma vez, com ou
 * sem referência. Sem aviso e sem aprovação (decisão de 26/10): a alteração
 * aparece no painel na hora e entra no aviso de encerramento do dia.
 *
 * Só o dono, com o dia atual da meta aberto — a mesma regra da edição.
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
  if (estaEncerrado(await store.getDia(meta.usuarioEmail, meta.dia))) {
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
    // A meta já classificada tem desfecho: o caminho é o encerramento, com a
    // reprogramação — a regra de 20/10 não muda.
    if (meta.status !== "pendente") return recusa(409, "Somente metas pendentes podem mudar de dia ou ser canceladas.");

    if (entrada.acao === "cancelar") {
      if ((await getTrackerStore().getRodando(meta.usuarioEmail))?.metaId === meta.id) {
        return recusa(409, RECUSA_CANCELAR_COM_CRONOMETRO);
      }
      if (!entrada.motivo) return recusa(422, "Informe o motivo do cancelamento.");
      if (motivoExigeDetalhe(entrada.motivo) && !entrada.detalhe) return recusa(422, "Descreva o motivo.");
      patch = { status: "cancelada", motivo: entrada.motivo, observacao: entrada.detalhe };
      registro = { ...base, tipo: "cancelamento", diaPara: "", motivo: entrada.motivo, detalhe: entrada.detalhe };
    } else {
      const novoDia = entrada.dia;
      if (novoDia < hoje) return recusa(422, "A nova data não pode ser anterior a hoje.");
      // O dia que passou se resolve no encerramento dele, com observação e
      // plano de ação — mudar de dia ali apagaria o que ficou para trás.
      if (meta.dia < hoje) {
        return recusa(
          409,
          "Metas de dias que já passaram não mudam de dia. Classifique a meta no encerramento desse dia e reprograme-a.",
        );
      }
      if (novoDia === meta.dia) return recusa(422, "Escolha uma data diferente da atual.");
      if (estaEncerrado(await store.getDia(meta.usuarioEmail, novoDia))) {
        return recusa(409, `O dia ${fmtDiaMes(novoDia)} já foi encerrado. Escolha outra data.`);
      }
      // As horas pertencem ao dia em que foram trabalhadas (o vínculo é pelo
      // início): levada a outro dia, a meta separaria as horas do dia delas.
      if ((await getTrackerStore().metasComHoras([meta.id])).size > 0) {
        return recusa(409, "Esta meta já tem horas apontadas. Classifique-a como Parcial no encerramento e reprograme-a.");
      }
      if (noPlano && novoDia !== diaPlanejado(meta, plano, hoje, registros) && !entrada.motivo) {
        return recusa(422, "Informe o motivo: a meta faz parte do planejamento enviado.");
      }
      if (motivoExigeDetalhe(entrada.motivo) && !entrada.detalhe) return recusa(422, "Descreva o motivo.");

      // Para o fim do dia de destino: as metas que já estavam lá foram
      // ordenadas por quem as planejou, e a que chega não fura a fila.
      const doDestino = await store.listMetas({ usuarioEmail: meta.usuarioEmail, desde: novoDia, ate: somarDias(novoDia, 1) });
      patch = { dia: novoDia, ordem: Math.max(0, ...doDestino.map((m) => m.ordem)) + 1 };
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
