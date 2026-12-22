import crypto from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import type { User } from "@/lib/users/types";
import { temPermissao } from "@/lib/rbac/resolve";
import { buildReference, parseNumber } from "@/lib/format";
import { COND_PADRAO } from "@/lib/condicoes-pagamento";
import { diaEmSaoPaulo } from "@/lib/expediente/regras";
import { devolverAoComercial, negociacaoDaProposta } from "@/lib/crm/retorno";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA, type Proposta } from "@/lib/propostas/types";
import { getOrcamentoStore } from "@/lib/orcamentos/store";
import { removerAnexo, salvarAnexo } from "@/lib/orcamentos/anexo-store";
import { DOCX_CONTENT_TYPE, sanitizarNomeAnexo, type AnexoRef, type Orcamento } from "@/lib/orcamentos/types";
import { criarOrcamentoDaProposta, valorEMetaDoForm } from "@/lib/orcamentos/da-proposta";
import { getUsoStore, reservarUso } from "@/lib/assistente/uso-store";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { getService } from "@/services/registry";
import { configuradorDoTipo } from "../catalogo";
import { getSolarParams } from "@/services/solar/params";
import { LIMITE_POR_HORA, ORIGEM_USO } from "../config";
import { preparoSchema, type AnexoProposta } from "../estado";
import { dadosComuns, lerFaturaSolar, montarEntradaSolar } from "../preparo";
import { criarCliente, mensagemDoErro } from "../servidor";
import { validarCampos } from "../campos-configurador";
import { garantirNaApi } from "./anexos";
import { formDaProposta, impressaoDoConteudo, montarDocx, sincronizarProposta } from "./documento";
import { conversaDaProposta } from "./migracao";
import { aprovacaoDaConversa, CONFIGURADOR_DEPOIS_DO_ENVIO } from "./aprovacao";
import { faltando, temRevisaoPendente } from "./regras";
import { getConversasStore } from "./store";
import { cartaoPublico, type CartaoDaConversa, type CartaoPublico, type Conversa, type EstadoDaConversa, type MensagemDaConversa } from "./tipos";

/**
 * O que acontece quando alguém clica num cartão da conversa. Quem clica age
 * com a PRÓPRIA permissão (enviar para Aprovações exige "orcamentos.criar"),
 * e o clique vale uma vez só: o cartão passa de pendente a resolvido num
 * comando atômico antes de a ação rodar. Se a ação falhar, ele volta a
 * pendente com o motivo, para tentar de novo.
 */

export class AcaoRecusada extends Error {
  constructor(
    message: string,
    readonly status = 409,
  ) {
    super(message);
  }
}

export interface ResultadoDoCartao {
  cartao: CartaoPublico;
  destino?: string;
  mensagem?: MensagemDaConversa;
  /** Depois de "Continuar aqui", a tela manda esta frase em nome da pessoa, e a conversa segue. */
  continuar?: string;
}

const nn = (n: number) => String(n).padStart(2, "0");
const nomeDe = (me: User) => me.name || me.email;

async function salvar(c: Conversa, estado: EstadoDaConversa, propostaId?: string): Promise<Conversa> {
  const salva = await getConversasStore().salvarEstado(c.id, estado, propostaId);
  if (!salva) throw new AcaoRecusada("Conversa não encontrada.", 404);
  return salva;
}

// ------------------------------------------------------------------ configurador

async function abrirConfigurador(c: Conversa, cartao: CartaoDaConversa, me: User, sinal?: AbortSignal): Promise<{ resultado: string; destino: string; conversa: Conversa }> {
  const chave = String(cartao.dados.chave ?? "");
  const servico = getService(chave);
  if (!servico) throw new AcaoRecusada("Configurador não encontrado.", 404);
  // Cartão antigo: o tipo de serviço mudou depois dele.
  if (chave !== configuradorDoTipo(c.estado.dados.tipoServico ?? "")) {
    throw new AcaoRecusada("O tipo de serviço mudou depois deste cartão. Peça o configurador de novo na conversa.", 409);
  }
  // Já está no configurador (outro cartão do mesmo serviço): só leva de novo para lá, em Aprovações ou não.
  const atual = c.estado.configurador;
  if (atual?.situacao === "aceito" && atual.propostaId) {
    if (atual.chave !== chave) throw new AcaoRecusada("A proposta já está sendo montada em outro configurador.", 409);
    if (await getPropostaStore().get(atual.propostaId)) {
      let conversa = c;
      // A aprovação do envio foi excluída: o envio não vale mais.
      if (c.estado.envio && !(await aprovacaoDaConversa(c))) {
        const { envio: _velho, ...semEnvio } = c.estado;
        void _velho;
        conversa = await salvar(c, semEnvio);
      }
      return { resultado: `${nomeDe(me)} abriu de novo o configurador de ${servico.label}.`, destino: `/nova/${chave}?proposta=${atual.propostaId}`, conversa };
    }
  }
  // Decisão do dono (19/12/2026): em Aprovações, a proposta não troca para o configurador.
  if (await aprovacaoDaConversa(c)) throw new AcaoRecusada(CONFIGURADOR_DEPOIS_DO_ENVIO, 409);
  const { campos } = validarCampos(chave, (cartao.dados.campos ?? {}) as Record<string, unknown>);
  const hoje = diaEmSaoPaulo(new Date().toISOString());
  const d = c.estado.dados;
  const store = getConversasStore();

  // O que a pessoa contou na conversa vai como descrição (o Solar lê dela o que a fatura não traz).
  const falas = (await store.mensagens(c.id)).filter((m) => m.papel === "pessoa").map((m) => m.texto);
  const descricao = falas.join("\n\n").slice(-6000);

  const anexosFatura: AnexoProposta[] = [];
  if (chave === "solar") {
    const ids = new Set(Array.isArray(cartao.dados.anexosFatura) ? (cartao.dados.anexosFatura as string[]) : []);
    const cliente = criarCliente();
    for (const a of await store.anexos(c.id)) {
      if (!ids.has(a.id)) continue;
      const fileId = await garantirNaApi(a, cliente);
      anexosFatura.push({ fileId, nome: a.nome, tipo: a.leitura === "pdf" ? "pdf" : "imagem", mediaType: a.mediaType ?? a.contentType, tamanho: a.tamanho, enviadoEm: a.enviadoEm });
    }
  }

  const form = preparoSchema.safeParse({
    clienteNome: d.clienteNome ?? "",
    cidadeUf: d.cidadeUf ?? "",
    localAtividade: d.localAtividade ?? "",
    engenheiroResponsavel: d.engenheiroResponsavel ?? "",
    tipoServico: d.tipoServico ?? servico.label,
    valorTotal: 0,
    cond: d.cond ?? COND_PADRAO,
    prazoExecucao: d.prazoExecucao ?? "",
    validadeDias: d.validadeDias ?? 20,
    dataEmissao: d.dataEmissao ?? hoje,
    referenciaSeq: c.seq,
    descricao,
    anexos: anexosFatura,
  });
  if (!form.success) throw new AcaoRecusada(form.error.issues[0]?.message ?? "Faltam dados para abrir o configurador.", 422);
  const formulario = form.data;

  const propostas = getPropostaStore();
  const anterior = c.propostaId ? await propostas.get(c.propostaId) : null;
  // O número e o ano são os da conversa (reservados na contagem única quando ela abriu).
  let dados: Record<string, unknown> = {
    ...dadosComuns(chave, formulario, c.seq, d.negociacaoId || negociacaoDaProposta(anterior?.dados)),
    referenciaAno: c.ano,
    ...campos,
  };
  const avisos: string[] = [];

  if (chave === "solar") {
    // O configurador só semeia o padrão da plataforma em proposta nova; o rascunho reaberto calcularia com os valores fixos do código.
    const p = await getSolarParams();
    dados = { ...dados, fator: p.fator, viagens: p.viagens, eficiencia: p.eficiencia, overloadDesejado: p.overloadDesejado };
    if (formulario.anexos.length || formulario.descricao) {
      const uso = getUsoStore(ORIGEM_USO);
      const registro = await reservarUso(uso, me.email, LIMITE_POR_HORA);
      if (!registro) throw new AcaoRecusada("Você atingiu o limite de pedidos por hora. Tente de novo mais tarde.", 429);
      let consumo: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
      let rodadas = 0;
      try {
        const r = await lerFaturaSolar({ cliente: criarCliente(), formulario, sinal });
        consumo = r.uso;
        rodadas = r.rodadas;
        if (!r.ok) throw new AcaoRecusada(r.mensagem, 422);
        const entrada = montarEntradaSolar(formulario, r.leitura);
        dados = { ...dados, ...entrada.dados };
        avisos.push(...entrada.resumo.observacoes);
      } catch (e) {
        if (e instanceof AcaoRecusada) throw e;
        if (e instanceof Anthropic.APIError) throw new AcaoRecusada(mensagemDoErro(e, me.role === "admin").mensagem, 502);
        throw e;
      } finally {
        await uso.concluir(registro, consumo, rodadas).catch((e) => console.error("Proposta em conversa: uso não registrado —", e));
      }
    }
  }

  const referencia = buildReference(servico.referencePrefix, formulario.clienteNome, c.seq, c.ano);
  // A leitura da fatura leva segundos: alguém pode ter mandado a proposta para Aprovações (pelo botão de Propostas) nesse meio-tempo.
  if (await aprovacaoDaConversa(c)) throw new AcaoRecusada(CONFIGURADOR_DEPOIS_DO_ENVIO, 409);
  /*
   * A proposta da conversa vira a do configurador, no lugar: o mesmo registro
   * e o mesmo número. Vale também para a que já tinha sido gerada (a aprovação
   * dela foi excluída, senão a troca teria sido recusada acima): criar outra
   * deixaria duas propostas com o mesmo número. O formulário gerado sai: era
   * o do documento da conversa, e Aprovações o leria como o do configurador.
   */
  const salva =
    anterior && anterior.serviceKey === SERVICO_IA
      ? await propostas.update(anterior.id, { serviceKey: chave, cliente: formulario.clienteNome, referencia, status: "rascunho", dados, formGerado: null })
      : await propostas.create({ serviceKey: chave, cliente: formulario.clienteNome, referencia, status: "rascunho", dados, manual: false, criadoPor: me.email });
  if (!salva) throw new AcaoRecusada("Proposta não encontrada.", 404);

  // O envio antigo (a aprovação foi excluída) não vale mais: o documento passa a sair do configurador.
  const { envio: _envio, ...semEnvio } = c.estado;
  void _envio;
  const estado: EstadoDaConversa = { ...semEnvio, configurador: { chave, situacao: "aceito", propostaId: salva.id } };
  const conversa = await salvar(c, estado, salva.id);
  const resultado = [`${nomeDe(me)} abriu o configurador de ${servico.label} com os dados da conversa.`, ...avisos.map((a) => `Conferir: ${a}`)].join("\n");
  return { resultado, destino: `/nova/${chave}?proposta=${salva.id}`, conversa };
}

// ------------------------------------------------------------------ envio

/** Grava o .docx como revisão do orçamento. Falso = essa revisão já existe. */
async function anexarRevisao(orc: Orcamento, revisao: number, referencia: string, buffer: Buffer, me: User): Promise<boolean> {
  const anexoId = crypto.randomUUID();
  const sufixo = revisao === 0 ? "" : ` - Rev ${nn(revisao)}`;
  const nome = sanitizarNomeAnexo(`${referencia || orc.referencia || "proposta"}${sufixo}.docx`);
  const { url, blob } = await salvarAnexo(orc.id, anexoId, nome, DOCX_CONTENT_TYPE, buffer);
  const anexo: AnexoRef = { id: anexoId, revisao, nome, tipo: "docx", contentType: DOCX_CONTENT_TYPE, tamanho: buffer.length, url, blob, enviadoPor: nomeDe(me), em: new Date().toISOString() };
  const ok = await getOrcamentoStore().addAnexo(orc.id, anexo);
  if (!ok) {
    await removerAnexo(anexo);
    return false;
  }
  return true;
}

/** O cartão vale para o conteúdo que estava na tela quando ele apareceu; os de antes desta regra não dizem qual era. */
async function conferirConteudo(c: Conversa, cartao: CartaoDaConversa, doConfigurador?: Proposta): Promise<void> {
  if (cartao.dados.conteudo !== (await impressaoDoConteudo(c, doConfigurador))) {
    throw new AcaoRecusada("O conteúdo da proposta mudou depois deste cartão. Confira o documento e peça o envio de novo na conversa.", 409);
  }
}

/**
 * A proposta pronta para gerar: a da conversa (sincronizada agora) ou a do
 * configurador, já gerada lá. Só com o mesmo conteúdo que o cartão mostrou.
 */
async function propostaParaGerar(c: Conversa, cartao: CartaoDaConversa, me: User, hoje: string) {
  const store = getPropostaStore();
  if (c.estado.configurador?.situacao === "aceito") {
    const p = c.estado.configurador.propostaId ? await store.get(c.estado.configurador.propostaId) : null;
    if (!p || p.status !== "gerada" || !p.formGerado) throw new AcaoRecusada("A proposta do configurador ainda não foi gerada. Gere o documento no configurador e envie depois.", 409);
    await conferirConteudo(c, cartao, p);
    return { proposta: p, form: p.formGerado };
  }
  if (!c.estado.documento) throw new AcaoRecusada("O documento ainda não foi redigido.", 409);
  const falta = faltando(c.estado.dados);
  if (falta.length) throw new AcaoRecusada(`Ainda falta ${falta.join(", ")}.`, 409);
  await conferirConteudo(c, cartao);
  const p = await sincronizarProposta(c, me, hoje);
  if (!p) throw new AcaoRecusada("Não foi possível preparar a proposta.", 500);
  const form = formDaProposta(p);
  if (!form) throw new AcaoRecusada("O documento ainda não foi redigido.", 409);
  return { proposta: p, form };
}

async function enviar(c: Conversa, cartao: CartaoDaConversa, me: User): Promise<{ resultado: string; destino: string; conversa: Conversa }> {
  if (!(await temPermissao(me, "orcamentos.criar"))) throw new AcaoRecusada("Você não tem permissão para enviar propostas para Aprovações. Peça a quem tem, ou a um administrador.", 403);
  // Envio cuja aprovação foi excluída não conta: a proposta vai de novo, com a mesma referência.
  if (c.estado.envio && (await getOrcamentoStore().get(c.estado.envio.orcamentoId))) throw new AcaoRecusada("A proposta já foi enviada.", 409);
  const hoje = diaEmSaoPaulo(new Date().toISOString());
  const { proposta, form } = await propostaParaGerar(c, cartao, me, hoje);
  const doc = await montarDocx(proposta.serviceKey, form, proposta.id);
  const propostas = getPropostaStore();
  const gerada = (await propostas.update(proposta.id, { status: "gerada", formGerado: form, referencia: doc.referencia || proposta.referencia })) ?? proposta;

  const negociacaoId = negociacaoDaProposta(gerada.dados);
  if (negociacaoId) {
    await devolverAoComercial({ negociacaoId, referencia: gerada.referencia, valor: parseNumber(doc.dados.valorTotal), momento: "gerada", autor: me.email, autorNome: nomeDe(me) });
  }

  const orcStore = getOrcamentoStore();
  const { orcamento } = await criarOrcamentoDaProposta(gerada, me);
  if (!orcamento.anexos.some((a) => a.revisao === 0)) await anexarRevisao(orcamento, 0, gerada.referencia, doc.buffer, me);
  if (orcamento.estacao === "rascunho") {
    await orcStore.transicionar(orcamento.id, { estacao: "em_revisao" }, { estacao: "rascunho", tipo: "enviar", mensagem: "Enviado para revisão pela conversa da proposta", autor: nomeDe(me) });
  }

  const estado: EstadoDaConversa = {
    ...c.estado,
    envio: { orcamentoId: orcamento.id, referencia: gerada.referencia, revisao: 0, versaoEnviada: c.estado.versaoDocumento, enviadoEm: new Date().toISOString(), enviadoPor: nomeDe(me) },
  };
  const conversa = await salvar(c, estado, gerada.id);
  return { resultado: `${nomeDe(me)} enviou a proposta para Aprovações como ${gerada.referencia} (Rev 00).`, destino: `/aprovacoes/${orcamento.id}`, conversa };
}

async function novaRevisao(c: Conversa, cartao: CartaoDaConversa, me: User): Promise<{ resultado: string; destino: string; conversa: Conversa }> {
  if (!(await temPermissao(me, "orcamentos.criar"))) throw new AcaoRecusada("Você não tem permissão para enviar propostas para Aprovações. Peça a quem tem, ou a um administrador.", 403);
  const envio = c.estado.envio;
  if (!envio) throw new AcaoRecusada("A proposta ainda não foi enviada.", 409);
  if (!temRevisaoPendente(c.estado)) throw new AcaoRecusada("O documento não mudou desde o último envio.", 409);
  const orcStore = getOrcamentoStore();
  const orc = await orcStore.get(envio.orcamentoId);
  if (!orc) throw new AcaoRecusada("A aprovação desta proposta foi excluída. Para mandar a proposta de novo, peça o envio na conversa.", 404);
  // Decisão do dono (16/12/2026): aprovada, só quem aprova reabre antes de uma revisão nova.
  if (orc.estacao === "aprovado") throw new AcaoRecusada("A proposta já foi aprovada. Quem aprova precisa reabri-la em Aprovações antes de uma nova revisão.", 409);
  if (orc.estacao === "cancelado") throw new AcaoRecusada("A aprovação desta proposta foi cancelada. Ela precisa ser reaberta em Aprovações antes de uma nova revisão.", 409);

  const hoje = diaEmSaoPaulo(new Date().toISOString());
  const { proposta, form } = await propostaParaGerar(c, cartao, me, hoje);
  const doc = await montarDocx(proposta.serviceKey, form, proposta.id);
  const gerada = (await getPropostaStore().update(proposta.id, { status: "gerada", formGerado: form })) ?? proposta;
  const revisao = Math.max(envio.revisao, ...orc.anexos.map((a) => a.revisao)) + 1;
  if (!(await anexarRevisao(orc, revisao, envio.referencia, doc.buffer, me))) throw new AcaoRecusada("Essa revisão acabou de ser enviada por outra pessoa.", 409);

  const { valor, formaPagamento } = valorEMetaDoForm(gerada.serviceKey, form);
  await orcStore.update(orc.id, {
    ...(valor !== undefined ? { valor } : {}),
    meta: { ...orc.meta, ...(formaPagamento ? { formaPagamento } : {}), regeneravel: true },
  });
  const resumo = String(cartao.dados.resumo ?? "").trim();
  const msg = `Rev ${nn(revisao)} enviada pela conversa da proposta${resumo ? `: ${resumo}` : ""}`;
  if (orc.estacao === "rascunho") {
    await orcStore.transicionar(orc.id, { estacao: "em_revisao" }, { estacao: "rascunho", tipo: "enviar", mensagem: msg, autor: nomeDe(me) });
  } else {
    await orcStore.appendHistorico(orc.id, { estacao: orc.estacao, tipo: "enviar", mensagem: msg, autor: nomeDe(me) });
  }
  const negociacaoId = negociacaoDaProposta(gerada.dados);
  if (negociacaoId && valor !== undefined && orc.valor !== valor) {
    await devolverAoComercial({ negociacaoId, referencia: envio.referencia, valor, momento: "gerada", autor: me.email, autorNome: nomeDe(me) });
  }

  const estado: EstadoDaConversa = { ...c.estado, envio: { ...envio, revisao, versaoEnviada: c.estado.versaoDocumento, enviadoEm: new Date().toISOString(), enviadoPor: nomeDe(me) } };
  const conversa = await salvar(c, estado);
  return { resultado: `${nomeDe(me)} enviou a Rev ${nn(revisao)} para Aprovações.`, destino: `/aprovacoes/${orc.id}`, conversa };
}

// ------------------------------------------------------------------ outra proposta

async function irParaOutra(cartao: CartaoDaConversa, me: User): Promise<{ resultado: string; destino: string }> {
  const propostaId = String(cartao.dados.propostaId ?? "");
  const p = await getPropostaStore().get(propostaId);
  if (!p) throw new AcaoRecusada("Essa proposta não existe mais.", 404);
  const alvo = await conversaDaProposta(propostaId, me);
  if (alvo) return { resultado: `${nomeDe(me)} foi para a conversa da proposta ${p.referencia}.`, destino: `/nova/proposta-ia/${alvo.id}` };
  return { resultado: `${nomeDe(me)} abriu a proposta ${p.referencia} no configurador.`, destino: `/nova/${p.serviceKey}?proposta=${p.id}` };
}

// ------------------------------------------------------------------ o clique

/** Quanto a trava da conversa vale para uma ação (a leitura da fatura do Solar pode levar um minuto). */
const TRAVA_DA_ACAO_S = 240;

export async function resolverCartao(p: { conversaId: string; cartaoId: string; acao: "confirmar" | "cancelar"; me: User; sinal?: AbortSignal }): Promise<ResultadoDoCartao> {
  const store = getConversasStore();
  const cartao = await store.cartao(p.cartaoId);
  if (!cartao || cartao.conversaId !== p.conversaId) throw new AcaoRecusada("Cartão não encontrado.", 404);
  if (cartao.situacao !== "pendente") {
    throw new AcaoRecusada(`Este cartão já foi ${cartao.situacao === "confirmado" ? "confirmado" : "dispensado"}${cartao.resolvidoPorNome ? ` por ${cartao.resolvidoPorNome}` : ""}.`, 409);
  }
  if (!(await store.travar(p.conversaId, p.me.email, TRAVA_DA_ACAO_S))) {
    throw new AcaoRecusada("Há uma resposta sendo escrita nesta conversa agora. Espere ela terminar e tente de novo.", 409);
  }
  try {
    const quem = { email: p.me.email, nome: nomeDe(p.me) };
    const resolvido = await store.resolverCartao(cartao.id, p.acao === "confirmar" ? "confirmado" : "cancelado", quem);
    if (!resolvido) throw new AcaoRecusada("Este cartão acabou de ser resolvido por outra pessoa.", 409);
    const conversa = await store.get(p.conversaId);
    if (!conversa) throw new AcaoRecusada("Conversa não encontrada.", 404);

    let resultado: string;
    let destino: string | undefined;
    let continuar: string | undefined;
    try {
      if (p.acao === "cancelar") {
        // Cartão antigo dispensado depois que a pessoa já foi para o configurador: o estado não volta atrás.
        if (cartao.tipo === "configurador" && conversa.estado.configurador?.situacao !== "aceito") {
          const chave = String(cartao.dados.chave ?? "");
          await salvar(conversa, { ...conversa.estado, configurador: { chave, situacao: "recusado" } });
          resultado = `${quem.nome} preferiu continuar a proposta aqui, sem o configurador.`;
          continuar = "Prefiro continuar aqui na conversa, sem o configurador.";
        } else {
          resultado = `${quem.nome} dispensou: ${cartao.titulo.replace(/\?$/, "")}.`;
        }
      } else if (cartao.tipo === "configurador") {
        ({ resultado, destino } = await abrirConfigurador(conversa, cartao, p.me, p.sinal));
      } else if (cartao.tipo === "enviar") {
        ({ resultado, destino } = await enviar(conversa, cartao, p.me));
      } else if (cartao.tipo === "nova_revisao") {
        ({ resultado, destino } = await novaRevisao(conversa, cartao, p.me));
      } else {
        ({ resultado, destino } = await irParaOutra(cartao, p.me));
      }
    } catch (e) {
      // A ação não aconteceu: o cartão volta a pendente com o motivo, para tentar de novo.
      const motivo = e instanceof AcaoRecusada ? e.message : "A ação falhou por um erro interno da plataforma. Tente de novo.";
      if (!(e instanceof AcaoRecusada)) console.error("Proposta em conversa: a ação do cartão falhou —", e);
      await store.atualizarCartao(cartao.id, { situacao: "pendente", erro: motivo, resolvidoPor: undefined, resolvidoPorNome: undefined, resolvidoEm: undefined });
      throw e instanceof AcaoRecusada ? e : new AcaoRecusada(motivo, 500);
    }

    const final = await store.atualizarCartao(cartao.id, { resultado, ...(destino ? { destino } : {}) });
    // A conversa de outra proposta não é fato DESTA conversa: só o cartão guarda.
    const mensagem = cartao.tipo === "ir_para_conversa" ? undefined : await store.acrescentar(p.conversaId, { papel: "registro", autorEmail: quem.email, autorNome: quem.nome, texto: resultado, anexos: [], cartoes: [] });
    return { cartao: cartaoPublico(final ?? resolvido), ...(destino ? { destino } : {}), ...(mensagem ? { mensagem } : {}), ...(continuar ? { continuar } : {}) };
  } finally {
    await store.soltar(p.conversaId, p.me.email);
  }
}
