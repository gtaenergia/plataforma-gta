import crypto from "node:crypto";
import type { User } from "@/lib/users/types";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { anoDe, numeroDaProposta } from "@/lib/propostas/numero";
import { getOrcamentoStore } from "@/lib/orcamentos/store";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { lerDados, todosOsAnexos, type AnexoProposta } from "../estado";
import { getConversasStore } from "./store";
import { ENGENHEIRO_PADRAO } from "./regras";
import type { AnexoGuardado, Conversa, EstadoDaConversa } from "./tipos";

/**
 * A conversa de uma proposta: a que já existe, ou — para uma Proposta com IA
 * feita no formulário antigo — uma conversa nova trazendo o que ela tinha
 * (os dados, o texto, a conversa de alterações e os anexos). Assim toda
 * proposta com IA abre do mesmo jeito, pela conversa.
 *
 * Proposta de configurador sem conversa devolve nulo: ela abre no configurador.
 */
export async function conversaDaProposta(propostaId: string, me: Pick<User, "email" | "name">): Promise<Conversa | null> {
  const store = getConversasStore();
  const existente = await store.porProposta(propostaId);
  if (existente) return existente;
  const p = await getPropostaStore().get(propostaId);
  if (!p || p.serviceKey !== SERVICO_IA) return null;

  const d = lerDados(p.dados);
  const orcamento = (await getOrcamentoStore().list()).find((o) => o.propostaId === p.id) ?? null;
  const estado: EstadoDaConversa = {
    dados: {
      ...(d.clienteNome ? { clienteNome: d.clienteNome } : {}),
      ...(d.cidadeUf ? { cidadeUf: d.cidadeUf } : {}),
      ...(d.localAtividade ? { localAtividade: d.localAtividade } : {}),
      ...(d.tipoServico ? { tipoServico: d.tipoServico } : {}),
      engenheiroResponsavel: d.engenheiroResponsavel || ENGENHEIRO_PADRAO,
      ...(d.valorTotal ? { valorTotal: d.valorTotal } : {}),
      ...(d.cond ? { cond: d.cond } : {}),
      ...(d.prazoExecucao ? { prazoExecucao: d.prazoExecucao } : {}),
      ...(d.validadeDias ? { validadeDias: Number(d.validadeDias) } : {}),
      ...(d.dataEmissao ? { dataEmissao: d.dataEmissao } : {}),
      ...(d.negociacaoId ? { negociacaoId: d.negociacaoId } : {}),
    },
    ...(d.rascunho ? { documento: d.rascunho } : {}),
    figuras: Array.isArray(d.figuras) ? d.figuras : [],
    versaoDocumento: d.rascunho ? 1 : 0,
    ...(orcamento
      ? {
          envio: {
            orcamentoId: orcamento.id,
            referencia: p.referencia,
            revisao: Math.max(0, ...orcamento.anexos.map((a) => a.revisao)),
            versaoEnviada: 1,
            enviadoEm: orcamento.criadoEm,
            enviadoPor: orcamento.criadoPorNome ?? orcamento.criadoPor,
          },
        }
      : {}),
  };
  // O número da proposta (a mesma regra de Propostas e do /api/gerar: o gravado, senão o impresso na referência).
  const n = numeroDaProposta(p);
  const ano = n?.ano ?? anoDe();
  const seq = n?.seq ?? NaN;
  const nomeDe = await nomesDaEquipe();
  const autorNome = nomeDe(p.criadoPor) ?? p.criadoPor;

  const conversa = await store.criar({
    criadoPor: p.criadoPor,
    criadoPorNome: autorNome,
    estado,
    propostaId: p.id,
    // Sem número próprio, ou com ele já usado por outra conversa: reserva na contagem única.
    ...(Number.isInteger(seq) && seq > 0 ? { seqPreferido: { ano, seq } } : {}),
  });
  // Duas pessoas abrindo ao mesmo tempo: só quem criou traz o histórico.
  if ((await store.mensagens(conversa.id)).length > 0) return conversa;

  // Os anexos antigos só existem na Files API (90 dias): ficam registrados sem original.
  const doFormulario = new Set((d.anexos ?? []).map((a) => a.fileId));
  const registrar = async (a: AnexoProposta): Promise<string> => {
    const g: AnexoGuardado = {
      id: crypto.randomUUID(),
      conversaId: conversa.id,
      nome: a.nome,
      tamanho: a.tamanho,
      contentType: a.mediaType || (a.tipo === "pdf" ? "application/pdf" : "image/jpeg"),
      leitura: a.tipo === "pdf" ? "pdf" : "imagem",
      descricao: "Arquivo da proposta antiga, sem cópia na plataforma.",
      ...(a.tipo === "imagem" ? { mediaType: a.mediaType } : {}),
      enviadoPor: p.criadoPor,
      enviadoPorNome: autorNome,
      enviadoEm: a.enviadoEm || p.criadoEm,
      url: "",
      blob: false,
      fileId: a.fileId,
      semOriginal: true,
    };
    await store.criarAnexo(g);
    return g.id;
  };
  const idsDe = new Map<string, string>();
  for (const a of todosOsAnexos(d)) idsDe.set(a.fileId, await registrar(a));

  // O rascunho vazio que o CRM abre não é proposta antiga: não tem o que trazer.
  const temHistorico = Boolean(d.rascunho || d.descricao?.trim() || d.conversa.length || idsDe.size);
  const registro = temHistorico
    ? "Proposta trazida do formulário anterior. A conversa continua daqui."
    : d.negociacaoId
      ? "Proposta aberta pela negociação do CRM. Quando for enviada, o valor volta para a negociação."
      : null;
  if (registro) {
    await store.acrescentar(conversa.id, { papel: "registro", autorEmail: me.email, autorNome: me.name || me.email, texto: registro, anexos: [], cartoes: [] });
  }
  if (d.descricao?.trim() || doFormulario.size) {
    await store.acrescentar(conversa.id, {
      papel: "pessoa",
      autorEmail: p.criadoPor,
      autorNome,
      texto: d.descricao?.trim() || "(enviou arquivos)",
      anexos: [...doFormulario].map((f) => idsDe.get(f)!).filter(Boolean),
      cartoes: [],
    });
  }
  for (const m of d.conversa) {
    await store.acrescentar(conversa.id, {
      papel: m.papel === "pessoa" ? "pessoa" : "plataforma",
      autorEmail: m.papel === "pessoa" ? p.criadoPor : "",
      autorNome: m.papel === "pessoa" ? autorNome : "Plataforma",
      texto: m.texto,
      anexos: (m.anexos ?? []).map((a) => idsDe.get(a.fileId)!).filter(Boolean),
      cartoes: [],
    });
  }
  return (await store.get(conversa.id)) ?? conversa;
}
