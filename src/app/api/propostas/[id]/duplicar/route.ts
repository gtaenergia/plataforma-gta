import { NextResponse } from "next/server";
import { getPropostaStore } from "@/lib/propostas/store";
import { getCurrentUser } from "@/lib/session";
import { SERVICO_IA } from "@/lib/propostas/types";
import { redigirProposta } from "@/lib/propostas/dados-sensiveis";
import { temPermissao } from "@/lib/rbac/resolve";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Duplica uma proposta: cria uma cópia em rascunho preservando toda a
 * configuração (`dados`), mas com NOVO nº sequencial de referência e data de
 * emissão de hoje. Serve para recotar um cliente antigo ou montar uma variação
 * sem sobrescrever a proposta original. O criador passa a ser quem duplicou.
 */
export async function POST(_req: Request, ctx: Ctx) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;

  const store = getPropostaStore();
  const original = await store.get(id);
  if (!original) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });

  // Novo nº e data de hoje; o restante da configuração é copiado como está.
  // O configurador reabre a partir de `dados`, então basta ajustar esses campos.
  // Sem o número da original: o store reserva o da cópia na contagem única do ano.
  const hoje = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
  const { referenciaSeq: _seq, referenciaAno: _ano, ...resto } = original.dados ?? {};
  void _seq;
  void _ano;
  const dados: Record<string, unknown> = { ...resto, dataEmissao: hoje };
  // Proposta com IA: a cópia abre uma conversa nova. As fotos ficam com a conversa
  // original (são arquivos dela); os gráficos, que são só números, vão junto.
  if (original.serviceKey === SERVICO_IA) {
    dados.conversa = [];
    dados.figuras = (Array.isArray(dados.figuras) ? dados.figuras : []).filter((f) => (f as { tipo?: string })?.tipo === "grafico");
  }

  const copia = await store.create({
    serviceKey: original.serviceKey,
    cliente: original.cliente,
    referencia: "", // o store reserva o número e gera a referência nova
    status: "rascunho",
    manual: original.manual,
    dados,
    criadoPor: user.email,
  });
  // A cópia guarda a equipe e as taxas da original; a resposta só as leva a quem pode vê-las.
  return NextResponse.json({ proposta: redigirProposta(copia, await temPermissao(user, "financeiro.ver")) }, { status: 201 });
}
