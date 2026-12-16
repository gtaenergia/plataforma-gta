import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { diaEmSaoPaulo } from "@/lib/expediente/regras";
import { SERVICO_IA } from "@/lib/propostas/types";
import { montarFormData, type DadosPropostaIa } from "@/lib/proposta-ia/estado";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { dadosDaPropostaIa } from "@/lib/proposta-ia/conversa/regras";
import { montarDocx } from "@/lib/proposta-ia/conversa/documento";

export const runtime = "nodejs";
export const maxDuration = 60;

type Ctx = { params: Promise<{ id: string }> };

/**
 * O .docx do documento atual da conversa, para a prévia ao lado e o botão
 * Baixar. Não registra nada no histórico: isso é o envio para Aprovações.
 */
export async function GET(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const c = pareceId(id) ? await getConversasStore().get(id) : null;
  if (!c) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  if (c.estado.configurador?.situacao === "aceito") return NextResponse.json({ error: "A proposta está sendo montada no configurador." }, { status: 409 });
  if (!c.estado.documento || !c.propostaId) return NextResponse.json({ error: "O documento ainda não foi redigido." }, { status: 404 });
  try {
    const dados = dadosDaPropostaIa(c, diaEmSaoPaulo(new Date().toISOString())) as unknown as DadosPropostaIa;
    const { buffer, referencia } = await montarDocx(SERVICO_IA, montarFormData(dados), c.propostaId);
    const baixar = new URL(req.url).searchParams.get("baixar") === "1";
    const nome = `${referencia || c.titulo}.docx`.replace(/[^\w.-]+/g, "_");
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `${baixar ? "attachment" : "inline"}; filename="${nome}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("Proposta em conversa: o documento não foi montado —", e);
    return NextResponse.json({ error: "Não foi possível montar o documento agora." }, { status: 500 });
  }
}
