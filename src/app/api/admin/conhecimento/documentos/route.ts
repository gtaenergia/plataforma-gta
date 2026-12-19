import { NextResponse } from "next/server";
import { exigirAdmin } from "@/lib/assistente/conhecimento-rotas";
import { documentosNoPainel } from "@/lib/documentos/consulta-da-assistente";
import { agendarLeituras, leituraHabilitada } from "@/lib/documentos/leitura-para-assistente";

export const runtime = "nodejs";
// Com o painel aberto, cada atualização retoma a leitura parada (a reserva impede duas ao mesmo tempo).
export const maxDuration = 300;

/** Os documentos de Documentos com a situação da leitura para a assistente, sem o texto. Só administradores. */
export async function GET(req: Request) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const documentos = await documentosNoPainel();
  agendarLeituras({ origem: new URL(req.url).origin, conferir: false });
  return NextResponse.json({ documentos, leituraHabilitada: leituraHabilitada() });
}
