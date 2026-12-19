import { NextResponse } from "next/server";
import { z } from "zod";
import { exigirAdmin, lerCorpo } from "@/lib/assistente/conhecimento-rotas";
import { getDocumentosStore } from "@/lib/documentos/documentos-store";
import { pareceId } from "@/lib/documentos/envio";
import { agendarLeituras, novaVersao } from "@/lib/documentos/leitura-para-assistente";
import { getLeiturasStore } from "@/lib/documentos/leituras-store";
import { resumoDaLeitura } from "@/lib/documentos/na-assistente";

export const runtime = "nodejs";
// "Ler de novo" segue lendo depois da resposta (`after()`), no tempo desta função.
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

const NAO_ENCONTRADO = "Documento não encontrado.";
const SEM_LEITURA = "Este documento ainda não tem leitura.";

/**
 * A leitura de um documento para a assistente (Painel do administrador ›
 * Conhecimento da assistente). Só administradores: veem o texto lido, mandam
 * ler de novo e tiram o documento da assistente sem excluí-lo de Documentos
 * (decisão do dono, 19/12/2026).
 */
async function documentoDe(ctx: Ctx) {
  const { id } = await ctx.params;
  return pareceId(id) ? await getDocumentosStore().get(id) : null;
}

/** O texto lido. */
export async function GET(_req: Request, ctx: Ctx) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const documento = await documentoDe(ctx);
  if (!documento) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  const leitura = await getLeiturasStore().obter(documento.id);
  if (!leitura) return NextResponse.json({ error: SEM_LEITURA }, { status: 404 });
  return NextResponse.json({ titulo: documento.titulo, conteudo: leitura.conteudo, leitura: resumoDaLeitura(leitura) });
}

const alteracaoSchema = z.object({ fora: z.boolean() }).strict();

/** Tira da assistente (`fora: true`) ou devolve (`fora: false`). O documento continua em Documentos. */
export async function PATCH(req: Request, ctx: Ctx) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const documento = await documentoDe(ctx);
  if (!documento) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  const corpo = await lerCorpo(req);
  if ("error" in corpo) return corpo.error;
  const dados = alteracaoSchema.safeParse(corpo.valor);
  if (!dados.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });
  if (!(await getLeiturasStore().definirFora(documento.id, dados.data.fora))) return NextResponse.json({ error: SEM_LEITURA }, { status: 404 });
  const leitura = await getLeiturasStore().obter(documento.id);
  return NextResponse.json({ leitura: leitura ? resumoDaLeitura(leitura) : null });
}

/** Lê de novo, do zero (uma leitura em curso para na hora). */
export async function POST(req: Request, ctx: Ctx) {
  const guarda = await exigirAdmin();
  if ("error" in guarda) return guarda.error;
  const documento = await documentoDe(ctx);
  if (!documento) return NextResponse.json({ error: NAO_ENCONTRADO }, { status: 404 });
  // Versão sem o resumo do arquivo (só a marca, única a cada pedido): quem pegar confere o arquivo atual e começa do zero.
  await getLeiturasStore().enfileirar(documento.id, novaVersao(""));
  agendarLeituras({ origem: new URL(req.url).origin, conferir: false });
  const leitura = await getLeiturasStore().obter(documento.id);
  return NextResponse.json({ leitura: leitura ? resumoDaLeitura(leitura) : null }, { status: 202 });
}
