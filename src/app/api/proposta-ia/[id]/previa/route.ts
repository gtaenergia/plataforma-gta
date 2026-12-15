import { NextResponse } from "next/server";
import { lerDados } from "@/lib/proposta-ia/estado";
import { carregarPropostaIa, docxDaProposta } from "@/lib/proposta-ia/servidor";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * O .docx do texto atual, para a prévia na tela e o botão "Baixar prévia".
 * Não registra nada no histórico nem avisa o CRM: isso é o "Está bom assim",
 * que passa pelo /api/gerar como qualquer proposta.
 */
export async function GET(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const proposta = await carregarPropostaIa(id);
  if (!proposta) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  const dados = lerDados(proposta.dados);
  if (!dados.rascunho) return NextResponse.json({ error: "Esta proposta ainda não foi redigida." }, { status: 409 });

  try {
    const { buffer, referencia } = docxDaProposta(dados);
    const baixar = new URL(req.url).searchParams.get("baixar") === "1";
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `${baixar ? "attachment" : "inline"}; filename="${referencia}-previa.docx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("Proposta com IA: a prévia falhou —", e);
    return NextResponse.json({ error: "Não foi possível montar a prévia do documento." }, { status: 500 });
  }
}
