import Anthropic from "@anthropic-ai/sdk";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getUsoStore } from "@/lib/assistente/uso-store";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { negociacaoDaProposta } from "@/lib/crm/retorno";
import { buildReference } from "@/lib/format";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { configuradorDoTipo } from "@/lib/proposta-ia/catalogo";
import { ORIGEM_USO, propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { preparoSchema } from "@/lib/proposta-ia/estado";
import { dadosComuns, lerFaturaSolar, montarEntradaSolar, type ResumoSolar } from "@/lib/proposta-ia/preparo";
import { criarCliente, MENSAGEM_LIMITE, mensagemDoErro, NAO_CONFIGURADO, passouDoLimite } from "@/lib/proposta-ia/servidor";
import { getCurrentUser } from "@/lib/session";
import { getService } from "@/services/registry";
import { getSolarParams } from "@/services/solar/params";

export const runtime = "nodejs";
// A leitura de uma fatura em PDF ou foto pode passar de um minuto.
export const maxDuration = 300;

const corpoSchema = z.object({
  propostaId: z.string().trim().min(1).max(100).optional(),
  formulario: z.unknown(),
});

/**
 * Serviço com configurador: prepara o rascunho com que o configurador abre, em
 * vez de redigir um texto livre. No Solar, lê a fatura de energia (consumo,
 * município, ligação, distribuidora, tarifa) para o configurador já abrir com
 * a simulação. Vindo de uma proposta com IA ainda em rascunho, ela é
 * convertida no lugar: o vínculo com o CRM e o registro no histórico seguem.
 */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!propostaIaHabilitada()) return NextResponse.json({ error: NAO_CONFIGURADO }, { status: 503 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const corpo = corpoSchema.safeParse(body);
  if (!corpo.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });
  const form = preparoSchema.safeParse(corpo.data.formulario);
  if (!form.success) {
    const primeiro = form.error.issues[0];
    return NextResponse.json({ error: primeiro?.message ?? "Dados inválidos." }, { status: 422 });
  }
  const formulario = form.data;
  const chave = configuradorDoTipo(formulario.tipoServico);
  const servico = chave ? getService(chave) : undefined;
  if (!chave || !servico) return NextResponse.json({ error: "Este tipo de serviço não tem configurador." }, { status: 422 });

  const store = getPropostaStore();
  const anterior = corpo.data.propostaId ? await store.get(corpo.data.propostaId) : null;
  if (corpo.data.propostaId && (!anterior || anterior.serviceKey !== SERVICO_IA)) {
    return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  }

  const seq = await store.nextSeq(chave);
  let dados = dadosComuns(chave, formulario, seq, negociacaoDaProposta(anterior?.dados));
  let resumo: ResumoSolar | null = null;

  if (chave === "solar") {
    // O configurador só semeia o padrão da plataforma em proposta nova; o
    // rascunho reaberto calcularia com os valores fixos do código.
    const p = await getSolarParams();
    dados = { ...dados, fator: p.fator, viagens: p.viagens, eficiencia: p.eficiencia, overloadDesejado: p.overloadDesejado };
  }

  // Só o Solar tem o que ler: a fatura de energia. Sem fatura nem descrição, abre só com os dados do cliente.
  if (chave === "solar" && (formulario.anexos.length || formulario.descricao)) {
    if (await passouDoLimite(me.email)) return NextResponse.json({ error: MENSAGEM_LIMITE }, { status: 429 });
    const uso = getUsoStore(ORIGEM_USO);
    const registro = await uso.iniciar(me.email);
    let consumo: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
    let rodadas = 0;
    try {
      const cliente = criarCliente();
      let expirados = false;
      let r;
      try {
        r = await lerFaturaSolar({ cliente, formulario, sinal: req.signal });
      } catch (e) {
        // Anexo com mais de 90 dias já saiu da API: lê só a descrição e avisa.
        if (!(e instanceof Anthropic.NotFoundError) || !formulario.anexos.length || req.signal.aborted) throw e;
        expirados = true;
        r = await lerFaturaSolar({ cliente, formulario: { ...formulario, anexos: [] }, sinal: req.signal });
      }
      consumo = r.uso;
      rodadas = r.rodadas;
      if (!r.ok) return NextResponse.json({ error: r.mensagem }, { status: 422 });
      const entrada = montarEntradaSolar(formulario, r.leitura);
      if (expirados) {
        entrada.resumo.observacoes.unshift("Os anexos desta proposta não estão mais disponíveis para leitura (ficam 90 dias). Para ler a fatura, anexe-a de novo.");
      }
      dados = { ...dados, ...entrada.dados };
      resumo = entrada.resumo;
    } catch (e) {
      if (req.signal.aborted) return NextResponse.json({ error: "Cancelado." }, { status: 499 });
      console.error("Proposta com IA: a leitura da fatura falhou —", e);
      const { status, mensagem } = mensagemDoErro(e, me.role === "admin");
      return NextResponse.json({ error: mensagem }, { status });
    } finally {
      await uso.concluir(registro, consumo, rodadas).catch((e) => console.error("Proposta com IA: uso não registrado —", e));
    }
  }

  const referencia = buildReference(servico.referencePrefix, formulario.clienteNome, seq, new Date().getFullYear());
  // Uma proposta já gerada fica como está, no histórico; o configurador abre um rascunho novo.
  const salva =
    anterior && anterior.status !== "gerada"
      ? await store.update(anterior.id, { serviceKey: chave, cliente: formulario.clienteNome, referencia, status: "rascunho", dados })
      : await store.create({
          serviceKey: chave,
          cliente: formulario.clienteNome,
          referencia,
          status: "rascunho",
          dados,
          manual: false,
          criadoPor: me.email,
        });
  if (!salva) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  return NextResponse.json({ proposta: salva, destino: `/nova/${chave}?proposta=${salva.id}`, servico: servico.label, resumo });
}
