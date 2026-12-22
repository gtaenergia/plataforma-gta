import crypto from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { formatBRL } from "@/lib/format";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA, rotuloDoServico } from "@/lib/propostas/types";
import { getOrcamentoStore } from "@/lib/orcamentos/store";
import { montarFormaPagamento } from "@/lib/condicoes-pagamento";
import { configuradorDoTipo, tipoDoCatalogo } from "../catalogo";
import { aprovacaoDaConversa, CONFIGURADOR_DEPOIS_DO_ENVIO, CONFIGURADOR_EM_APROVACOES } from "./aprovacao";
import { totalDosItens } from "../estado";
import { MAX_FIGURAS, figuraGraficoSchema, type Figura } from "../figuras";
import { camposDoConfigurador, descreverCampos, validarCampos } from "../campos-configurador";
import { impressaoDoConteudo, sincronizarProposta } from "./documento";
import { getConversasStore } from "./store";
import { PEDIDO_DO_CONFIGURADOR } from "./prompt";
import { conferirDocumento, configuradorPendente, faltando, referenciaDaConversa, temRevisaoPendente } from "./regras";
import type { AnexoGuardado, CartaoDaConversa, Conversa, DadosDaProposta, EstadoDaConversa } from "./tipos";

/**
 * As ferramentas do modelo na conversa da proposta.
 *
 * Duas famílias:
 * - as que REGISTRAM (dados da proposta, texto do documento, figuras): gravam
 *   na hora, porque o efeito é visível e reversível na própria conversa — a
 *   prévia muda ao lado e a pessoa pede outra coisa se não gostar;
 * - as que AGEM fora da conversa (abrir o configurador, enviar para
 *   Aprovações, mandar revisão, ir para outra conversa): só criam um CARTÃO,
 *   guardado no servidor. A ação acontece quando alguém clica, com a
 *   permissão de quem clicou (ver acoes.ts).
 */

/** Recusa que o modelo lê e explica à pessoa. */
export class Recusa extends Error {}

export interface ContextoDaFerramenta {
  /** A conversa, com o estado atual — as ferramentas o alteram e chamam `salvar`. */
  conversa: Conversa;
  anexos: AnexoGuardado[];
  quem: { email: string; nome: string };
  hoje: string;
  salvar(estado: EstadoDaConversa, propostaId?: string): Promise<void>;
}

export interface ResultadoDaFerramenta {
  paraOModelo: string;
  cartao?: CartaoDaConversa;
  /** A versão nova do documento, quando ele mudou. */
  documento?: number;
}

export interface FerramentaDaConversa {
  definicao: Anthropic.Beta.Messages.BetaTool;
  rotulo: string;
  esquema: z.ZodTypeAny;
  executar(entrada: never, ctx: ContextoDaFerramenta): Promise<ResultadoDaFerramenta>;
}

const json = (v: unknown) => JSON.stringify(v);
const idCurto = () => `f${crypto.randomBytes(3).toString("hex")}`;
const nn = (n: number) => String(n).padStart(2, "0");

/** O documento mudou: sobe a versão, grava a conversa e a proposta do histórico. */
async function gravarDocumento(ctx: ContextoDaFerramenta, estado: EstadoDaConversa): Promise<number> {
  estado.versaoDocumento += 1;
  ctx.conversa.estado = estado;
  const proposta = await sincronizarProposta(ctx.conversa, ctx.quem, ctx.hoje);
  await ctx.salvar(estado, proposta?.id);
  if (proposta) ctx.conversa.propostaId = proposta.id;
  return estado.versaoDocumento;
}

function exigirDocumentoAqui(estado: EstadoDaConversa): void {
  if (estado.configurador?.situacao === "aceito") {
    throw new Recusa("A proposta está sendo montada no configurador: o documento sai de lá. Para mudar o texto aqui, a pessoa precisaria recomeçar sem o configurador.");
  }
}

// ------------------------------------------------------------------ registrar_dados

const parcelaSchema = z.object({ pct: z.number().positive().max(100), texto: z.string().trim().min(1).max(200) });
const entradaDados = z
  .object({
    clienteNome: z.string().trim().min(1).max(200),
    cidadeUf: z.string().trim().min(1).max(120),
    localAtividade: z.string().trim().max(300),
    tipoServico: z.string().trim().min(1).max(120),
    engenheiroResponsavel: z.string().trim().min(1).max(120),
    valorTotal: z.number().positive().max(1e9),
    condicoes: z.union([z.object({ modo: z.literal("combinar") }), z.object({ modo: z.literal("parcelas"), parcelas: z.array(parcelaSchema).min(1).max(12) })]),
    prazoExecucao: z.string().trim().min(1).max(300),
    validadeDias: z.number().int().min(1).max(365),
    dataEmissao: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  })
  .partial();

const registrarDados: FerramentaDaConversa = {
  rotulo: "Anotando os dados da proposta…",
  esquema: entradaDados,
  definicao: {
    name: "registrar_dados",
    description:
      "Registra os dados da proposta que a pessoa disse. Mande só os campos novos ou corrigidos; os outros ficam como estão. O valor (valorTotal, em reais) só quando a pessoa disser o número — nunca sugira nem estime. Devolve o que está registrado, o que ainda falta para redigir e o título da conversa.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: {
        clienteNome: { type: "string", description: "Nome do cliente (empresa ou pessoa)." },
        cidadeUf: { type: "string", description: "Ex.: Goiânia/GO." },
        localAtividade: { type: "string", description: "Local ou obra, quando diferente da cidade." },
        tipoServico: { type: "string", description: "Nome exato do catálogo, ou nome curto do serviço fora dele." },
        engenheiroResponsavel: { type: "string" },
        valorTotal: { type: "number", description: "Valor total em reais, dito pela pessoa." },
        condicoes: {
          type: "object",
          description: 'Condições de pagamento: {"modo":"combinar"} ou {"modo":"parcelas","parcelas":[{"pct":50,"texto":"na contratação"},{"pct":50,"texto":"na entrega"}]}. A soma dos percentuais é 100.',
          properties: {
            modo: { type: "string", enum: ["parcelas", "combinar"] },
            parcelas: { type: "array", items: { type: "object", properties: { pct: { type: "number" }, texto: { type: "string" } }, required: ["pct", "texto"] } },
          },
          required: ["modo"],
        },
        prazoExecucao: { type: "string", description: 'Ex.: "30 a 45 dias após a aprovação da proposta".' },
        validadeDias: { type: "integer", description: "Validade da proposta em dias (padrão 20)." },
        dataEmissao: { type: "string", description: "aaaa-mm-dd (padrão: hoje)." },
      },
    },
  },
  async executar(e: z.infer<typeof entradaDados>, ctx) {
    const estado: EstadoDaConversa = { ...ctx.conversa.estado, dados: { ...ctx.conversa.estado.dados } };
    const d: DadosDaProposta = estado.dados;
    const mudou: string[] = [];
    const set = <K extends keyof DadosDaProposta>(k: K, v: DadosDaProposta[K] | undefined) => {
      if (v === undefined) return;
      if (JSON.stringify(d[k]) !== JSON.stringify(v)) mudou.push(k);
      d[k] = v;
    };
    set("clienteNome", e.clienteNome);
    set("cidadeUf", e.cidadeUf);
    set("localAtividade", e.localAtividade);
    set("engenheiroResponsavel", e.engenheiroResponsavel);
    set("valorTotal", e.valorTotal);
    set("prazoExecucao", e.prazoExecucao);
    set("validadeDias", e.validadeDias);
    set("dataEmissao", e.dataEmissao);
    if (e.condicoes) {
      if (e.condicoes.modo === "parcelas") {
        const soma = e.condicoes.parcelas.reduce((s, p) => s + p.pct, 0);
        if (Math.abs(soma - 100) > 0.01) throw new Recusa(`As parcelas somam ${soma}%: a soma precisa ser 100%. Confirme com a pessoa.`);
        set("cond", { modo: "parcelas", parcelas: e.condicoes.parcelas.map((p) => ({ pct: String(p.pct), texto: p.texto })) });
      } else {
        set("cond", { modo: "combinar", parcelas: [] });
      }
    }
    if (e.tipoServico !== undefined) {
      const doCatalogo = tipoDoCatalogo(e.tipoServico);
      set("tipoServico", doCatalogo?.label ?? e.tipoServico);
      // Outro serviço, outra oferta de configurador.
      const chave = configuradorDoTipo(d.tipoServico ?? "");
      if (estado.configurador && estado.configurador.chave !== chave && estado.configurador.situacao !== "aceito") delete estado.configurador;
    }
    ctx.conversa.estado = estado;
    await ctx.salvar(estado);
    const falta = faltando(d);
    const pendente = configuradorPendente(estado);
    return {
      paraOModelo: json({
        registrado: mudou,
        dados: { ...d, valorTotal: d.valorTotal ? formatBRL(d.valorTotal) : undefined, cond: d.cond ? montarFormaPagamento(d.cond, d.valorTotal ?? 0) : undefined },
        falta,
        titulo: referenciaDaConversa(ctx.conversa) ?? ctx.conversa.titulo,
        ...(pendente ? { configurador: `O serviço tem configurador (${pendente}). ${PEDIDO_DO_CONFIGURADOR}` } : {}),
        ...(ctx.conversa.estado.envio && mudou.some((m) => m === "clienteNome" || m === "tipoServico")
          ? { aviso: "A proposta já foi enviada: a referência ficou congelada no envio e não muda." }
          : {}),
      }),
    };
  },
};

// ------------------------------------------------------------------ preparar_configurador

const entradaConfigurador = z.object({ campos: z.record(z.unknown()).default({}) });

const prepararConfigurador: FerramentaDaConversa = {
  rotulo: "Preparando o configurador…",
  esquema: entradaConfigurador,
  definicao: {
    name: "preparar_configurador",
    description:
      "Oferece o configurador do serviço (o 'gerador' que calcula o preço e, no Solar, a simulação). NÃO abre nada: mostra um cartão com 'Abrir o configurador' e 'Continuar aqui'. Mande em `campos` os dados técnicos que a pessoa já disse, com as chaves do configurador (a ferramenta devolve a lista de campos aceitos quando você errar). Cliente e cidade precisam estar registrados.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      properties: { campos: { type: "object", description: "Campos técnicos do configurador já ditos pela pessoa (sem preço)." } },
    },
  },
  async executar(e: z.infer<typeof entradaConfigurador>, ctx) {
    const estado = ctx.conversa.estado;
    const chave = configuradorDoTipo(estado.dados.tipoServico ?? "");
    if (!chave) throw new Recusa("Este tipo de serviço não tem configurador: redija na conversa.");
    if (estado.configurador?.situacao === "aceito") {
      if (await aprovacaoDaConversa(ctx.conversa)) {
        throw new Recusa(CONFIGURADOR_EM_APROVACOES);
      }
      throw new Recusa("A pessoa já foi para o configurador desta proposta: o botão do painel leva até ele. Para voltar a redigir aqui, o rascunho do configurador precisa ser excluído em Propostas.");
    }
    // Decisão do dono (19/12/2026): proposta em Aprovações não troca para o configurador.
    if (await aprovacaoDaConversa(ctx.conversa)) throw new Recusa(CONFIGURADOR_DEPOIS_DO_ENVIO);
    if (!estado.dados.clienteNome || !estado.dados.cidadeUf) throw new Recusa("Registre antes o cliente e a cidade/UF: o configurador abre com eles.");
    const { campos, problemas } = validarCampos(chave, e.campos);
    const rotulo = tipoDoCatalogo(estado.dados.tipoServico ?? "")?.label ?? chave;
    const solar = chave === "solar";
    const faturas = solar ? ctx.anexos.filter((a) => (a.leitura === "pdf" || a.leitura === "imagem") && !a.semOriginal).slice(-4) : [];
    const linhas = [
      `Serviço: ${rotulo}`,
      `Cliente: ${estado.dados.clienteNome} — ${estado.dados.cidadeUf}`,
      ...Object.entries(campos).map(([k, v]) => {
        // Como a tela mostra: o rótulo do campo, sim/não e o rótulo da opção.
        const c = camposDoConfigurador(chave).find((x) => x.chave === k);
        const valor =
          typeof v === "boolean" ? (v ? "sim" : "não")
          : c?.opcoes?.find((o) => String(o.valor) === String(v))?.rotulo ?? `${String(v)}${c?.unidade && c.tipo === "numero" ? ` ${c.unidade}` : ""}`;
        return `${c?.rotulo ?? k}: ${valor}`;
      }),
      ...(solar ? [faturas.length ? `A fatura de energia (${faturas.map((a) => a.nome).join(", ")}) será lida para preencher o consumo.` : "Sem fatura anexada: o consumo é preenchido no configurador."] : []),
    ];
    const cartao = await getConversasStore().criarCartao({
      conversaId: ctx.conversa.id,
      tipo: "configurador",
      titulo: `Montar no configurador de ${rotulo}?`,
      linhas,
      botaoConfirmar: "Abrir o configurador",
      botaoCancelar: "Continuar aqui",
      dados: { chave, campos, anexosFatura: faturas.map((a) => a.id) },
    });
    const novo: EstadoDaConversa = { ...estado, configurador: { chave, situacao: "oferecido" } };
    ctx.conversa.estado = novo;
    await ctx.salvar(novo);
    return {
      cartao,
      paraOModelo: json({
        cartao: "Mostrado. NADA foi aberto ainda: espere a escolha da pessoa.",
        campos_aceitos: campos,
        ...(problemas.length ? { problemas, campos_do_configurador: descreverCampos(chave) } : {}),
      }),
    };
  },
};

// ------------------------------------------------------------------ atualizar_documento

const itemEntrada = z.object({ descricao: z.string(), valor: z.number(), condicao: z.string().default("") });
const entradaDocumento = z.object({
  titulo: z.string(),
  objeto: z.string(),
  itens: z.array(itemEntrada).max(40),
  observacoes: z.array(z.string()).max(20).default([]),
  prazoExecucao: z.string(),
});

const atualizarDocumento: FerramentaDaConversa = {
  rotulo: "Redigindo o documento…",
  esquema: entradaDocumento,
  definicao: {
    name: "atualizar_documento",
    description:
      "Grava o texto do documento da proposta (substitui a versão anterior inteira): título, objeto, itens do escopo (com valor em reais e condição), observações e prazo. A soma dos itens tem de ser o valor registrado. A prévia na tela é atualizada. Recusa se faltar dado essencial ou se o configurador ainda não foi oferecido.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      required: ["titulo", "objeto", "itens", "observacoes", "prazoExecucao"],
      properties: {
        titulo: { type: "string" },
        objeto: { type: "string" },
        itens: {
          type: "array",
          items: {
            type: "object",
            required: ["descricao", "valor", "condicao"],
            properties: { descricao: { type: "string" }, valor: { type: "number", description: "Reais. 0 = incluso no escopo." }, condicao: { type: "string" } },
          },
        },
        observacoes: { type: "array", items: { type: "string" } },
        prazoExecucao: { type: "string" },
      },
    },
  },
  async executar(e: z.infer<typeof entradaDocumento>, ctx) {
    const estado: EstadoDaConversa = { ...ctx.conversa.estado, dados: { ...ctx.conversa.estado.dados } };
    exigirDocumentoAqui(estado);
    const pendente = configuradorPendente(estado);
    if (pendente) throw new Recusa(`O serviço tem configurador (${pendente}): ofereça-o com preparar_configurador e espere a escolha da pessoa antes de redigir.`);
    const falta = faltando(estado.dados);
    if (falta.length) throw new Recusa(`Ainda falta ${falta.join(", ")}. Pergunte à pessoa antes de redigir.`);
    const r = conferirDocumento(e, estado.dados);
    if (!r.ok) throw new Recusa(`O documento não foi gravado: ${r.problemas.join("; ")}. Corrija e chame de novo.`);
    // A emissão fica fixada no primeiro texto: a referência e o documento passam a ter o mesmo ano.
    if (!estado.dados.dataEmissao) estado.dados.dataEmissao = ctx.hoje;
    estado.documento = r.documento;
    const versao = await gravarDocumento(ctx, estado);
    // Envio cuja aprovação foi excluída: a revisão nova não serve, o caminho é mandar de novo.
    const aprovacaoDoEnvio = estado.envio ? await getOrcamentoStore().get(estado.envio.orcamentoId) : null;
    const sobreOEnvio = !estado.envio
      ? null
      : !aprovacaoDoEnvio
        ? "A aprovação do envio anterior foi excluída: quando a pessoa estiver de acordo, ofereça enviar_para_aprovacao (vai com a mesma referência)."
        : temRevisaoPendente(estado)
          ? "A proposta já foi enviada: esta versão ainda não está em Aprovações. Ofereça enviar_nova_revisao quando a pessoa estiver de acordo."
          : null;
    return {
      documento: versao,
      paraOModelo: json({
        ok: true,
        versao,
        referencia: referenciaDaConversa(ctx.conversa),
        total: formatBRL(totalDosItens(r.documento.itens)),
        ...(sobreOEnvio ? { envio: sobreOEnvio } : {}),
      }),
    };
  },
};

// ------------------------------------------------------------------ figuras

const entradaImagem = z.object({
  anexoId: z.string().uuid(),
  legenda: z.string().trim().min(1).max(200),
  largura: z.enum(["inteira", "metade"]).default("inteira"),
});

const inserirImagem: FerramentaDaConversa = {
  rotulo: "Pondo a imagem no documento…",
  esquema: entradaImagem,
  definicao: {
    name: "inserir_imagem",
    description: "Põe no documento uma foto ou imagem ANEXADA na conversa (PNG ou JPG), com legenda objetiva. Só depois de o documento existir.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      required: ["anexoId", "legenda"],
      properties: {
        anexoId: { type: "string", description: "O id do anexo (lista de anexos do contexto)." },
        legenda: { type: "string" },
        largura: { type: "string", enum: ["inteira", "metade"] },
      },
    },
  },
  async executar(e: z.infer<typeof entradaImagem>, ctx) {
    const estado: EstadoDaConversa = { ...ctx.conversa.estado, figuras: [...ctx.conversa.estado.figuras] };
    exigirDocumentoAqui(estado);
    if (!estado.documento) throw new Recusa("Redija o documento antes de pôr figuras.");
    if (estado.figuras.length >= MAX_FIGURAS) throw new Recusa(`O documento já tem ${MAX_FIGURAS} figuras, o máximo.`);
    const a = ctx.anexos.find((x) => x.id === e.anexoId);
    if (!a) throw new Recusa("Esse anexo não é desta conversa.");
    if (a.leitura !== "imagem" || a.semOriginal) throw new Recusa(`"${a.nome}" não é uma imagem guardada na plataforma.`);
    if (a.mediaType && !/^image\/(png|jpeg|gif)$/.test(a.mediaType)) throw new Recusa(`"${a.nome}" não está em PNG ou JPG: peça a foto nesses formatos.`);
    const figura: Figura = { id: idCurto(), tipo: "imagem", anexoId: a.id, legenda: e.legenda, largura: e.largura };
    estado.figuras.push(figura);
    const versao = await gravarDocumento(ctx, estado);
    return { documento: versao, paraOModelo: json({ ok: true, figura: figura.id, versao }) };
  },
};

const inserirGrafico: FerramentaDaConversa = {
  rotulo: "Montando o gráfico…",
  esquema: figuraGraficoSchema.innerType().omit({ id: true, tipo: true }),
  definicao: {
    name: "inserir_grafico",
    description:
      "Põe no documento um gráfico de COLUNAS agrupadas com números que a pessoa deu ou que estão nos anexos (nunca inventados): categorias no eixo (ex.: meses) e até 4 séries, cada uma com um valor por categoria. Só depois de o documento existir.",
    eager_input_streaming: true,
    input_schema: {
      type: "object",
      required: ["titulo", "legenda", "categorias", "series"],
      properties: {
        titulo: { type: "string" },
        legenda: { type: "string" },
        categorias: { type: "array", items: { type: "string" } },
        series: { type: "array", items: { type: "object", required: ["nome", "valores"], properties: { nome: { type: "string" }, valores: { type: "array", items: { type: "number" } } } } },
        unidade: { type: "string", description: 'Ex.: "kWh", "R$".' },
      },
    },
  },
  async executar(e: Omit<z.infer<typeof figuraGraficoSchema>, "id" | "tipo">, ctx) {
    const estado: EstadoDaConversa = { ...ctx.conversa.estado, figuras: [...ctx.conversa.estado.figuras] };
    exigirDocumentoAqui(estado);
    if (!estado.documento) throw new Recusa("Redija o documento antes de pôr figuras.");
    if (estado.figuras.length >= MAX_FIGURAS) throw new Recusa(`O documento já tem ${MAX_FIGURAS} figuras, o máximo.`);
    const g = figuraGraficoSchema.safeParse({ ...e, id: idCurto(), tipo: "grafico" });
    if (!g.success) throw new Recusa(`O gráfico não foi montado: ${g.error.issues.map((i) => i.message).join("; ")}`);
    estado.figuras.push(g.data);
    const versao = await gravarDocumento(ctx, estado);
    return { documento: versao, paraOModelo: json({ ok: true, figura: g.data.id, versao }) };
  },
};

const entradaRemover = z.object({ id: z.string().min(1).max(40) });
const removerFigura: FerramentaDaConversa = {
  rotulo: "Tirando a figura…",
  esquema: entradaRemover,
  definicao: {
    name: "remover_figura",
    description: "Tira uma figura (foto ou gráfico) do documento, pelo id da lista de figuras do contexto.",
    eager_input_streaming: true,
    input_schema: { type: "object", required: ["id"], properties: { id: { type: "string" } } },
  },
  async executar(e: z.infer<typeof entradaRemover>, ctx) {
    const estado: EstadoDaConversa = { ...ctx.conversa.estado, figuras: ctx.conversa.estado.figuras.filter((f) => f.id !== e.id) };
    if (estado.figuras.length === ctx.conversa.estado.figuras.length) throw new Recusa("Não há figura com esse id no documento.");
    const versao = await gravarDocumento(ctx, estado);
    return { documento: versao, paraOModelo: json({ ok: true, versao }) };
  },
};

// ------------------------------------------------------------------ envio

const vazio = z.object({}).passthrough();

const CARTAO_DO_CONTEUDO = "O cartão vale para o conteúdo atual: se os dados ou o documento mudarem antes do clique, chame a ferramenta de novo.";

const enviarParaAprovacao: FerramentaDaConversa = {
  rotulo: "Preparando o envio…",
  esquema: vazio,
  definicao: {
    name: "enviar_para_aprovacao",
    description: "Prepara o envio da proposta para Aprovações (o .docx vai como Rev 00). NÃO envia: mostra um cartão de confirmação. Use só depois de a pessoa dizer que está pronta.",
    eager_input_streaming: true,
    input_schema: { type: "object", properties: {} },
  },
  async executar(_e: unknown, ctx) {
    const c = ctx.conversa;
    // Envio cuja aprovação foi excluída não conta: a proposta pode ir de novo, com a mesma referência.
    if (c.estado.envio && (await getOrcamentoStore().get(c.estado.envio.orcamentoId))) {
      throw new Recusa("A proposta já foi enviada. Para mandar o texto novo, use enviar_nova_revisao.");
    }
    let valor = c.estado.dados.valorTotal ?? 0;
    let servico = c.estado.dados.tipoServico ?? "";
    if (c.estado.configurador?.situacao === "aceito") {
      const p = c.estado.configurador.propostaId ? await getPropostaStore().get(c.estado.configurador.propostaId) : null;
      if (!p || p.status !== "gerada" || !p.formGerado) throw new Recusa("A proposta do configurador ainda não foi gerada. Peça à pessoa para gerar o documento no configurador e depois enviar.");
      servico = rotuloDoServico(p.serviceKey, p.dados) || servico;
      valor = 0;
    } else {
      if (!c.estado.documento) throw new Recusa("O documento ainda não foi redigido.");
      const falta = faltando(c.estado.dados);
      if (falta.length) throw new Recusa(`Ainda falta ${falta.join(", ")}.`);
      valor = totalDosItens(c.estado.documento.itens);
    }
    const ref = referenciaDaConversa(c) ?? c.titulo;
    const cartao = await getConversasStore().criarCartao({
      conversaId: c.id,
      tipo: "enviar",
      titulo: "Enviar a proposta para Aprovações?",
      linhas: [
        `Referência: ${ref}`,
        `Cliente: ${c.estado.dados.clienteNome ?? "—"}`,
        `Serviço: ${servico || "—"}`,
        ...(valor > 0 ? [`Valor: ${formatBRL(valor)}`] : []),
        "Vai como Rev 00, em .docx, e entra em revisão. Depois disso a referência não muda mais.",
      ],
      botaoConfirmar: "Enviar para Aprovações",
      botaoCancelar: "Agora não",
      dados: { conteudo: await impressaoDoConteudo(c) },
    });
    return { cartao, paraOModelo: json({ cartao: `Mostrado. NADA foi enviado ainda: o envio acontece quando a pessoa clicar. ${CARTAO_DO_CONTEUDO}` }) };
  },
};

const entradaRevisao = z.object({ resumo: z.string().trim().min(1).max(400) });
const enviarNovaRevisao: FerramentaDaConversa = {
  rotulo: "Preparando a revisão…",
  esquema: entradaRevisao,
  definicao: {
    name: "enviar_nova_revisao",
    description: "Depois do primeiro envio: prepara a revisão seguinte (Rev 01, 02…) com o documento atual, para a aprovação. NÃO envia: mostra um cartão. `resumo` diz em uma frase o que mudou.",
    eager_input_streaming: true,
    input_schema: { type: "object", required: ["resumo"], properties: { resumo: { type: "string" } } },
  },
  async executar(e: z.infer<typeof entradaRevisao>, ctx) {
    const c = ctx.conversa;
    const envio = c.estado.envio;
    if (!envio) throw new Recusa("A proposta ainda não foi enviada: use enviar_para_aprovacao.");
    const orc = await getOrcamentoStore().get(envio.orcamentoId);
    if (!orc) throw new Recusa("A aprovação deste envio foi excluída: para mandar a proposta de novo, use enviar_para_aprovacao.");
    if (!temRevisaoPendente(c.estado)) throw new Recusa("O documento não mudou desde o último envio: não há revisão nova para mandar.");
    if (orc?.estacao === "aprovado") throw new Recusa("A proposta já foi aprovada. Quem aprova precisa reabri-la em Aprovações antes de uma nova revisão.");
    if (orc?.estacao === "cancelado") throw new Recusa("A aprovação desta proposta foi cancelada. Ela precisa ser reaberta em Aprovações antes de uma nova revisão.");
    const valorNovo = c.estado.documento ? totalDosItens(c.estado.documento.itens) : 0;
    const proxima = envio.revisao + 1;
    const cartao = await getConversasStore().criarCartao({
      conversaId: c.id,
      tipo: "nova_revisao",
      titulo: `Enviar a Rev ${nn(proxima)} para Aprovações?`,
      linhas: [
        `Referência: ${envio.referencia}`,
        `O que mudou: ${e.resumo}`,
        ...(orc?.valor && valorNovo && Math.abs(orc.valor - valorNovo) > 0.009 ? [`Valor: de ${formatBRL(orc.valor)} para ${formatBRL(valorNovo)}`] : valorNovo ? [`Valor: ${formatBRL(valorNovo)}`] : []),
      ],
      botaoConfirmar: "Enviar revisão",
      botaoCancelar: "Agora não",
      dados: { resumo: e.resumo, conteudo: await impressaoDoConteudo(c) },
    });
    return { cartao, paraOModelo: json({ cartao: `Mostrado. NADA foi enviado ainda. ${CARTAO_DO_CONTEUDO}` }) };
  },
};

// ------------------------------------------------------------------ outra proposta

const entradaOutra = z.object({ referencia: z.string().trim().min(3).max(120) });
const normalizarRef = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");

const abrirOutraConversa: FerramentaDaConversa = {
  rotulo: "Procurando a proposta…",
  esquema: entradaOutra,
  definicao: {
    name: "abrir_conversa_da_proposta",
    description: "Quando pedirem para alterar OUTRA proposta: procura pela referência (inteira ou um trecho, ex.: SPDA-007) e mostra um cartão para ir à conversa dela. Não altera nada.",
    eager_input_streaming: true,
    input_schema: { type: "object", required: ["referencia"], properties: { referencia: { type: "string" } } },
  },
  async executar(e: z.infer<typeof entradaOutra>, ctx) {
    const alvo = normalizarRef(e.referencia);
    const todas = (await getPropostaStore().list()).filter((p) => p.referencia && p.id !== ctx.conversa.propostaId && !p.manual);
    const exatas = todas.filter((p) => normalizarRef(p.referencia) === alvo);
    const achadas = exatas.length ? exatas : todas.filter((p) => normalizarRef(p.referencia).includes(alvo));
    if (achadas.length === 0) throw new Recusa(`Não achei proposta com a referência "${e.referencia}". Peça a referência completa à pessoa.`);
    if (achadas.length > 1) {
      throw new Recusa(`Mais de uma proposta corresponde a "${e.referencia}": ${achadas.slice(0, 6).map((p) => p.referencia).join(", ")}${achadas.length > 6 ? "…" : ""}. Pergunte qual.`);
    }
    const p = achadas[0];
    const temConversa = Boolean(await getConversasStore().porProposta(p.id)) || p.serviceKey === SERVICO_IA;
    const cartao = await getConversasStore().criarCartao({
      conversaId: ctx.conversa.id,
      tipo: "ir_para_conversa",
      titulo: `Ir para a ${temConversa ? "conversa" : "proposta"} ${p.referencia}?`,
      linhas: [`Cliente: ${p.cliente}`, `Serviço: ${rotuloDoServico(p.serviceKey, p.dados)}`, ...(temConversa ? [] : ["Esta proposta foi montada no configurador: ela abre lá."])],
      botaoConfirmar: temConversa ? "Ir para a conversa" : "Abrir a proposta",
      botaoCancelar: "Ficar aqui",
      dados: { propostaId: p.id },
    });
    return { cartao, paraOModelo: json({ cartao: "Mostrado. Esta conversa continua aqui; a outra abre se a pessoa clicar." }) };
  },
};

/** A ordem é fixa: a lista de ferramentas entra no prefixo que a API guarda em cache. */
export const FERRAMENTAS_DA_CONVERSA: FerramentaDaConversa[] = [
  registrarDados,
  prepararConfigurador,
  atualizarDocumento,
  inserirImagem,
  inserirGrafico,
  removerFigura,
  enviarParaAprovacao,
  enviarNovaRevisao,
  abrirOutraConversa,
];

export const acharFerramenta = (nome: string) => FERRAMENTAS_DA_CONVERSA.find((f) => f.definicao.name === nome);
