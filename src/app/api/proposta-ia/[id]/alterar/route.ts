import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getUsoStore } from "@/lib/assistente/uso-store";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { getPropostaStore } from "@/lib/propostas/store";
import { configuradorDoTipo } from "@/lib/proposta-ia/catalogo";
import { ANEXO_MAX_QTD, MAX_ALTERACOES, MAX_CARACTERES_PEDIDO, ORIGEM_USO, propostaIaHabilitada } from "@/lib/proposta-ia/config";
import {
  anexoSchema,
  brl,
  formularioSchema,
  lerDados,
  todosOsAnexos,
  totalDosItens,
  type DadosPropostaIa,
  type MensagemConversa,
} from "@/lib/proposta-ia/estado";
import { redigir } from "@/lib/proposta-ia/redacao";
import {
  carregarPropostaIa,
  criarCliente,
  docxDaProposta,
  MENSAGEM_LIMITE,
  mensagemDoErro,
  NAO_CONFIGURADO,
  passouDoLimite,
  USE_O_CONFIGURADOR,
} from "@/lib/proposta-ia/servidor";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

const corpoSchema = z.object({
  pedido: z.string().trim().min(3, "Escreva o que precisa mudar.").max(MAX_CARACTERES_PEDIDO, `O pedido passa de ${MAX_CARACTERES_PEDIDO} caracteres.`),
  /** Arquivos enviados junto com o pedido (já carregados por /api/proposta-ia/anexos). */
  anexos: z.array(anexoSchema).max(ANEXO_MAX_QTD).default([]),
});

/**
 * Um pedido de alteração: o texto volta inteiro, com a mudança aplicada, e a
 * conversa fica guardada na proposta (é o histórico que o modelo relê no
 * pedido seguinte). Se o valor total mudar, a resposta diz de quanto para
 * quanto — o preço nunca muda em silêncio.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!propostaIaHabilitada()) return NextResponse.json({ error: NAO_CONFIGURADO }, { status: 503 });
  const { id } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const corpo = corpoSchema.safeParse(body);
  if (!corpo.success) return NextResponse.json({ error: corpo.error.issues[0]?.message ?? "Dados inválidos." }, { status: 422 });
  const { pedido, anexos } = corpo.data;

  const proposta = await carregarPropostaIa(id);
  if (!proposta) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  const dados = lerDados(proposta.dados);
  const form = formularioSchema.safeParse(dados);
  if (!form.success || !dados.rascunho) {
    return NextResponse.json({ error: "Esta proposta ainda não foi redigida. Preencha o formulário primeiro." }, { status: 409 });
  }
  if (configuradorDoTipo(form.data.tipoServico)) return NextResponse.json({ error: USE_O_CONFIGURADOR }, { status: 409 });
  const pedidosFeitos = dados.conversa.filter((m) => m.papel === "pessoa").length;
  if (pedidosFeitos >= MAX_ALTERACOES) {
    return NextResponse.json(
      { error: `Esta proposta chegou a ${MAX_ALTERACOES} alterações. Para continuar, volte ao formulário e redija de novo com a descrição atualizada.` },
      { status: 409 },
    );
  }

  const anteriores = todosOsAnexos(dados);
  if (anexos.length && anteriores.length + anexos.length > ANEXO_MAX_QTD) {
    const restam = Math.max(0, ANEXO_MAX_QTD - anteriores.length);
    return NextResponse.json(
      { error: `No máximo ${ANEXO_MAX_QTD} anexos por proposta. ${restam ? `Ainda cabe${restam === 1 ? "" : "m"} ${restam}.` : "Esta proposta já chegou ao limite."}` },
      { status: 422 },
    );
  }

  if (await passouDoLimite(me.email)) return NextResponse.json({ error: MENSAGEM_LIMITE }, { status: 429 });

  const uso = getUsoStore(ORIGEM_USO);
  const registro = await uso.iniciar(me.email);
  let consumo: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
  let rodadas = 0;
  try {
    const pedirAlteracao = (semArquivos: boolean) =>
      redigir({ cliente: criarCliente(), formulario: form.data, conversa: dados.conversa, pedido, anexosDoPedido: anexos, semArquivos, sinal: req.signal });
    let r: Awaited<ReturnType<typeof redigir>>;
    try {
      r = await pedirAlteracao(false);
    } catch (e) {
      // Os anexos ficam 90 dias no serviço. Vencidos, a alteração segue sem os
      // arquivos: o texto atual já incorpora o que foi tirado deles, e refazer
      // a redação do zero perderia as alterações já pedidas.
      if (!(e instanceof Anthropic.NotFoundError) || !anteriores.length || req.signal.aborted) throw e;
      r = await pedirAlteracao(true);
    }
    consumo = r.uso;
    rodadas = r.rodadas;
    if (!r.ok) return NextResponse.json({ error: r.mensagem }, { status: 422 });

    const antes = totalDosItens(dados.rascunho.itens);
    const depois = totalDosItens(r.rascunho.itens);
    const aviso = Math.abs(antes - depois) >= 0.005 ? ` O valor total mudou de ${brl(antes)} para ${brl(depois)}.` : "";
    const agora = new Date().toISOString();
    const conversa: MensagemConversa[] = [
      ...dados.conversa,
      { papel: "pessoa", texto: pedido, em: agora, ...(anexos.length ? { anexos } : {}) },
      { papel: "plataforma", texto: r.mensagem + aviso, em: agora, rascunho: r.rascunho },
    ];
    const novos: DadosPropostaIa = { ...(dados as DadosPropostaIa), ...form.data, rascunho: r.rascunho, conversa, etapa: "alteracoes" };
    const { referencia } = docxDaProposta(novos);
    // Texto mudou: a proposta volta a ser rascunho até a pessoa aprovar e gerar de novo.
    const salva = await getPropostaStore().update(id, { referencia, status: "rascunho", dados: novos as unknown as Record<string, unknown> });
    if (!salva) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
    return NextResponse.json({ proposta: salva, mensagem: r.mensagem + aviso });
  } catch (e) {
    if (req.signal.aborted) return NextResponse.json({ error: "Cancelado." }, { status: 499 });
    console.error("Proposta com IA: a alteração falhou —", e);
    const { status, mensagem } = mensagemDoErro(e, me.role === "admin");
    return NextResponse.json({ error: mensagem }, { status });
  } finally {
    await uso.concluir(registro, consumo, rodadas).catch((e) => console.error("Proposta com IA: uso não registrado —", e));
  }
}
