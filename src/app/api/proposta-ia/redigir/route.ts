import { NextResponse } from "next/server";
import { z } from "zod";
import { getUsoStore } from "@/lib/assistente/uso-store";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { negociacaoDaProposta } from "@/lib/crm/retorno";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { configuradorDoTipo } from "@/lib/proposta-ia/catalogo";
import { ORIGEM_USO, propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { formularioSchema, type DadosPropostaIa } from "@/lib/proposta-ia/estado";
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
// Uma redação com anexos pode passar de um minuto (plano da Vercel com Fluid compute: até 300 s).
export const maxDuration = 300;

const corpoSchema = z.object({
  propostaId: z.string().trim().min(1).max(100).optional(),
  formulario: z.unknown(),
});

/**
 * Redige a proposta a partir do formulário — a primeira versão, ou uma nova do
 * zero quando a pessoa volta ao formulário e muda os dados. Só grava no
 * histórico depois que o texto sai: uma falha não apaga a versão anterior.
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
  const form = formularioSchema.safeParse(corpo.data.formulario);
  if (!form.success) {
    const primeiro = form.error.issues[0];
    return NextResponse.json({ error: primeiro?.message ?? "Dados inválidos.", issues: form.error.flatten() }, { status: 422 });
  }
  const formulario = form.data;
  if (configuradorDoTipo(formulario.tipoServico)) return NextResponse.json({ error: USE_O_CONFIGURADOR }, { status: 409 });

  const anterior = corpo.data.propostaId ? await carregarPropostaIa(corpo.data.propostaId) : null;
  if (corpo.data.propostaId && !anterior) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });

  if (await passouDoLimite(me.email)) return NextResponse.json({ error: MENSAGEM_LIMITE }, { status: 429 });

  const uso = getUsoStore(ORIGEM_USO);
  const registro = await uso.iniciar(me.email);
  let consumo: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
  let rodadas = 0;
  try {
    const r = await redigir({ cliente: criarCliente(), formulario, conversa: [], sinal: req.signal });
    consumo = r.uso;
    rodadas = r.rodadas;
    if (!r.ok) return NextResponse.json({ error: r.mensagem }, { status: 422 });

    const negociacaoId = negociacaoDaProposta(anterior?.dados);
    const dados: DadosPropostaIa = {
      ...formulario,
      ...(negociacaoId ? { negociacaoId } : {}),
      rascunho: r.rascunho,
      conversa: [{ papel: "plataforma", texto: r.mensagem, em: new Date().toISOString(), rascunho: r.rascunho }],
      etapa: "revisao",
    };
    const { referencia } = docxDaProposta(dados);
    const store = getPropostaStore();
    const salva = anterior
      ? await store.update(anterior.id, { cliente: formulario.clienteNome, referencia, status: "rascunho", dados: dados as unknown as Record<string, unknown> })
      : await store.create({
          serviceKey: SERVICO_IA,
          cliente: formulario.clienteNome,
          referencia,
          status: "rascunho",
          dados: dados as unknown as Record<string, unknown>,
          manual: false,
          criadoPor: me.email,
        });
    if (!salva) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
    return NextResponse.json({ proposta: salva, mensagem: r.mensagem });
  } catch (e) {
    if (req.signal.aborted) return NextResponse.json({ error: "Cancelado." }, { status: 499 });
    console.error("Proposta com IA: a redação falhou —", e);
    const { status, mensagem } = mensagemDoErro(e, me.role === "admin");
    return NextResponse.json({ error: mensagem }, { status });
  } finally {
    await uso.concluir(registro, consumo, rodadas).catch((e) => console.error("Proposta com IA: uso não registrado —", e));
  }
}
