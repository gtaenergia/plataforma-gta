import { NextResponse } from "next/server";
import { getPropostaStore } from "@/lib/propostas/store";
import { createPropostaSchema } from "@/lib/propostas/types";
import { getCurrentUser } from "@/lib/session";
import { nomesDaEquipe } from "@/lib/users/diretorio";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";

export const runtime = "nodejs";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const propostas = await getPropostaStore().list();

  // Resolve o nome do criador a partir do e-mail (apenas exibição). Quem saiu
  // da equipe aparece como "Nome (Desativado)".
  const nomeDe = await nomesDaEquipe();
  const enriquecidas = propostas.map((p) => ({
    ...p,
    criadoPorNome: nomeDe(p.criadoPor ?? "") ?? p.criadoPor,
  }));

  // propostaId → conversaId: o botão "Conversa" das propostas que nasceram numa conversa.
  const conversas = await getConversasStore()
    .conversasDasPropostas()
    .catch(() => ({}));
  return NextResponse.json({ propostas: enriquecidas, conversas });
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = createPropostaSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }

  const proposta = await getPropostaStore().create({ ...parsed.data, criadoPor: user.email });
  return NextResponse.json({ proposta }, { status: 201 });
}
