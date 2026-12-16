import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { NAO_CONFIGURADO } from "@/lib/proposta-ia/servidor";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { ENGENHEIRO_PADRAO, resumoDaConversa } from "@/lib/proposta-ia/conversa/regras";
import { ESTADO_INICIAL } from "@/lib/proposta-ia/conversa/tipos";

export const runtime = "nodejs";

/** As conversas mais recentes, de todos (a conversa da proposta é compartilhada). */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const conversas = await getConversasStore().listar(60);
  return NextResponse.json({ conversas: conversas.map(resumoDaConversa) });
}

/**
 * Abre uma conversa nova e reserva o número da proposta (decisão do dono,
 * 16/12/2026: o título é a referência, e o número fica reservado desde aqui).
 * O piso é o maior número já usado pelas propostas com IA do ano, para não
 * repetir o de uma proposta antiga do formulário.
 */
export async function POST() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!propostaIaHabilitada()) return NextResponse.json({ error: NAO_CONFIGURADO }, { status: 503 });
  const piso = await getPropostaStore().nextSeq(SERVICO_IA);
  const conversa = await getConversasStore().criar({
    criadoPor: me.email,
    criadoPorNome: me.name || me.email,
    estado: { ...ESTADO_INICIAL, dados: { engenheiroResponsavel: ENGENHEIRO_PADRAO } },
    piso,
  });
  return NextResponse.json({ conversa: { id: conversa.id, titulo: conversa.titulo } }, { status: 201 });
}
