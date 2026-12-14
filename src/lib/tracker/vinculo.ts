import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";
import { conferirVinculoMeta, limitesDoDia, type RecusaVinculo } from "@/lib/expediente/regras";
import { getExpedienteStore } from "@/lib/expediente/store";
import { estaEncerrado, fimDaMeta, type Meta } from "@/lib/expediente/types";
import { getTaskStore } from "@/lib/tasks/store";
import { getTrackerStore, LIMPAR } from "./store";

/**
 * O vínculo entre um lançamento de horas e uma meta do Expediente, conferido
 * no servidor.
 *
 * A tela já filtra as metas do dia, mas a rota não confia nela: até aqui a
 * coerência entre tarefa, cliente e categoria só existia no formulário, e
 * qualquer outro cliente da API podia gravar uma tarefa com o cliente de outra.
 *
 * SOMENTE SERVIDOR (lê os stores do Expediente e das Tarefas).
 */

export interface VinculoMeta {
  metaId: string;
  /** Sempre o da meta — o enviado pela tela é ignorado. Ausente = meta avulsa. */
  tarefaId?: string;
  /** Da tarefa da meta; a rota só os usa quando o lançamento chega sem eles. */
  cliente: string;
  categoria: string;
}

/**
 * Os ids são `crypto.randomUUID()` nos dois backends, e no Postgres a coluna é
 * `uuid`: um texto qualquer no `WHERE id = …` derrubaria a consulta com erro 500
 * em vez de responder "não encontrada".
 */
const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export async function resolverVinculoMeta(e: {
  metaId: string;
  donoEmail: string;
  inicioIso: string;
  /** O lançamento já está ligado a esta meta e só o início muda (ver `conferirVinculoMeta`). */
  jaVinculada?: boolean;
}): Promise<VinculoMeta | RecusaVinculo> {
  const store = getExpedienteStore();
  const meta = pareceId(e.metaId) ? await store.getMeta(e.metaId) : null;
  if (!meta) return { status: 422, error: "Meta não encontrada." };

  // Na meta de vários dias vale o último dia (onde fica o resultado dela).
  const registro = await store.getDia(meta.usuarioEmail, fimDaMeta(meta));
  const recusa = conferirVinculoMeta({
    meta, donoEmail: e.donoEmail, inicio: e.inicioIso, diaEncerrado: estaEncerrado(registro), jaVinculada: e.jaVinculada,
  });
  if (recusa) return recusa;

  const tarefa = meta.tarefaId && pareceId(meta.tarefaId) ? await getTaskStore().get(meta.tarefaId) : null;
  return {
    metaId: meta.id,
    tarefaId: meta.tarefaId || undefined,
    cliente: tarefa?.cliente ?? "",
    categoria: tarefa?.categoria ?? "",
  };
}

/**
 * Mexer nas horas que um lançamento já deu a uma meta — desvincular, trocar de
 * meta, mudar o início ou o fim, excluir o lançamento — também exige o dia da
 * meta aberto: são as horas por meta do relatório enviado no encerramento.
 * Meta que já não existe não segura nada: o vínculo órfão pode ser desfeito.
 *
 * `acao` só escolhe a mensagem: "desvincular" quando a meta sai do lançamento,
 * "alterar" quando ela fica e as horas mudam.
 */
export async function conferirDiaDaMeta(metaId: string, acao: "desvincular" | "alterar"): Promise<RecusaVinculo | null> {
  if (!pareceId(metaId)) return null;
  const store = getExpedienteStore();
  const meta = await store.getMeta(metaId);
  if (!meta || !estaEncerrado(await store.getDia(meta.usuarioEmail, fimDaMeta(meta)))) return null;
  const para = acao === "desvincular" ? "desvincular horas das metas dele" : "alterar as horas das metas dele";
  return { status: 409, error: `O expediente de ${fmtDiaMes(fimDaMeta(meta))} está encerrado. Reabra-o para ${para}.` };
}

/**
 * A tarefa da meta mudou: os lançamentos ligados a ela vão junto.
 *
 * Com meta, a tarefa do lançamento é a da meta (ver `resolverVinculoMeta`). Se
 * só a meta mudasse, as horas já apontadas continuariam contando na tarefa
 * antiga, e a meta mostraria uma tarefa cujas horas estão em outra. Cliente e
 * categoria seguem a régua da troca de meta num lançamento: o gravado era o da
 * tarefa anterior, então passam a ser os da nova — vazios, sem tarefa.
 *
 * A busca cobre o período da meta com um dia de folga de cada lado: o
 * lançamento só se liga à meta do dia em que começa, e a meta com horas não
 * muda de dia nem encolhe deixando horas de fora.
 *
 * Devolve quantos lançamentos foram atualizados.
 */
export async function levarHorasParaTarefa(
  meta: Pick<Meta, "id" | "usuarioEmail" | "dia" | "diaFim">,
  tarefaId: string,
): Promise<number> {
  const tracker = getTrackerStore();
  const lancamentos = (
    await tracker.list({
      usuarioEmail: meta.usuarioEmail,
      desde: limitesDoDia(somarDias(meta.dia, -1)).desde,
      ate: limitesDoDia(somarDias(fimDaMeta(meta), 1)).ate,
    })
  ).filter((e) => e.metaId === meta.id);
  if (lancamentos.length === 0) return 0;

  const tarefa = tarefaId && pareceId(tarefaId) ? await getTaskStore().get(tarefaId) : null;
  for (const e of lancamentos) {
    await tracker.update(e.id, { tarefaId: tarefaId || LIMPAR, cliente: tarefa?.cliente ?? "", categoria: tarefa?.categoria ?? "" });
  }
  return lancamentos.length;
}
