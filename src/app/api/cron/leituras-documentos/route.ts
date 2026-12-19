import { NextResponse } from "next/server";
import { agendarLeituras } from "@/lib/documentos/leitura-para-assistente";

export const runtime = "nodejs";
export const maxDuration = 300;

/**
 * A continuação da leitura dos documentos para a assistente (ver
 * `lib/documentos/leitura-para-assistente.ts`): cada fatia do trabalho, ao
 * acabar o tempo dela com algo ainda por ler, pede esta rota, que responde na
 * hora e segue lendo depois da resposta. Não está no vercel.json: quem chama é
 * a própria leitura (e o cron diário de limpeza, que também confere a fila).
 *
 * Fica em /api/cron/ porque é chamada sem sessão de navegador, autenticada como
 * os crons: `Authorization: Bearer <CRON_SECRET>`.
 */
function autorizado(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (secret) return req.headers.get("authorization") === `Bearer ${secret}`;
  // Sem CRON_SECRET: permitido só fora de produção (para testes locais).
  return process.env.NODE_ENV !== "production";
}

function continuar(req: Request) {
  if (!autorizado(req)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  const cadeia = Number.parseInt(req.headers.get("x-gta-cadeia") ?? "0", 10);
  agendarLeituras({ origem: new URL(req.url).origin, cadeia: Number.isFinite(cadeia) && cadeia > 0 ? cadeia : 0 });
  return NextResponse.json({ ok: true }, { status: 202 });
}

export async function GET(req: Request) {
  return continuar(req);
}
export async function POST(req: Request) {
  return continuar(req);
}
