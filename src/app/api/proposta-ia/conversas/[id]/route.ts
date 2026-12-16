import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getOrcamentoStore } from "@/lib/orcamentos/store";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { conversaParaATela } from "@/lib/proposta-ia/conversa/turno";
import { faltando, temRevisaoPendente } from "@/lib/proposta-ia/conversa/regras";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** A conversa inteira, para a tela: estado, mensagens, cartões (sem o que é só do servidor) e anexos. */
export async function GET(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const conversa = pareceId(id) ? await getConversasStore().get(id) : null;
  if (!conversa) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  const resto = await conversaParaATela(conversa);
  const orc = conversa.estado.envio ? await getOrcamentoStore().get(conversa.estado.envio.orcamentoId) : null;
  return NextResponse.json({
    conversa: {
      id: conversa.id,
      titulo: conversa.titulo,
      propostaId: conversa.propostaId,
      estado: conversa.estado,
      falta: faltando(conversa.estado.dados),
      revisaoPendente: temRevisaoPendente(conversa.estado),
      aprovacao: orc ? { id: orc.id, estacao: orc.estacao, referencia: orc.referencia } : null,
      ocupada: conversa.ocupadaAte && new Date(conversa.ocupadaAte).getTime() > Date.now() ? { por: conversa.ocupadaPor } : null,
      criadoPorNome: conversa.criadoPorNome,
      criadoEm: conversa.criadoEm,
    },
    ...resto,
  });
}
