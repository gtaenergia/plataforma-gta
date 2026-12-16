import { NextResponse } from "next/server";
import { z } from "zod";
import {
  LINK_DO_CARTAO,
  MAX_MENSAGENS_GUARDADAS,
  MAX_TEXTO_GUARDADO,
  tituloDaConversa,
  type MensagemGuardada,
} from "@/lib/assistente/conversas";
import { getConversasStore } from "@/lib/assistente/conversas-store";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/**
 * Uma conversa guardada do assistente: abrir (GET), guardar (PUT, a tela manda
 * a conversa inteira depois de cada resposta) e excluir (DELETE). Só a dona da
 * conversa a enxerga — para qualquer outra pessoa, ela não existe (404).
 */

type Ctx = { params: Promise<{ id: string }> };

const NAO_ACHADA = "Conversa não encontrada.";
/** Teto do corpo inteiro: 200 mensagens no limite de tamanho passariam muito disso. */
const MAX_CORPO = 2_000_000;

const texto = (max: number) => z.string().max(max);
const cartaoSchema = z.object({
  tipo: z.enum(["tarefa", "contato", "fornecedor"]),
  chave: texto(100),
  titulo: texto(300),
  linhas: z.array(z.object({ rotulo: texto(100), valor: texto(4000) })).max(30),
  dados: z.record(z.string(), z.unknown()),
  // "Criando…" interrompido volta a esperar o clique: a tela não sabe se a tarefa chegou ao servidor.
  estado: z.enum(["pendente", "criando", "criada", "cancelada"]).transform((e) => (e === "criando" ? "pendente" : e)),
  // Só os caminhos que um cartão produz: o link vira um <Link> na tela.
  link: z.string().regex(LINK_DO_CARTAO).optional().catch(undefined),
});
const corpoSchema = z.object({
  mensagens: z
    .array(
      z.object({
        papel: z.enum(["usuario", "assistente"]),
        texto: texto(MAX_TEXTO_GUARDADO),
        cartoes: z.array(cartaoSchema).max(10).optional(),
      }),
    )
    .min(1)
    .max(MAX_MENSAGENS_GUARDADAS),
});

type Contexto =
  | { ok: false; erro: NextResponse }
  | { ok: true; me: NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>; id: string };

async function contexto(ctx: Ctx): Promise<Contexto> {
  const me = await getCurrentUser();
  if (!me) return { ok: false, erro: NextResponse.json({ error: "Não autenticado." }, { status: 401 }) };
  const { id } = await ctx.params;
  if (!z.string().uuid().safeParse(id).success) return { ok: false, erro: NextResponse.json({ error: NAO_ACHADA }, { status: 404 }) };
  return { ok: true, me, id };
}

export async function GET(_req: Request, ctx: Ctx): Promise<NextResponse> {
  const c = await contexto(ctx);
  if (!c.ok) return c.erro;
  const conversa = await getConversasStore().obter(c.me.email, c.id);
  if (!conversa) return NextResponse.json({ error: NAO_ACHADA }, { status: 404 });
  return NextResponse.json({ conversa });
}

export async function PUT(req: Request, ctx: Ctx): Promise<NextResponse> {
  const c = await contexto(ctx);
  if (!c.ok) return c.erro;
  const bruto = await req.text().catch(() => "");
  if (bruto.length > MAX_CORPO) return NextResponse.json({ error: "A conversa ficou grande demais para guardar." }, { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(bruto);
  } catch {
    return NextResponse.json({ error: "Conversa inválida." }, { status: 400 });
  }
  const parsed = corpoSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Conversa inválida." }, { status: 400 });

  // Mensagem vazia (o assistente que só preparou um cartão tem texto vazio) fica; sem cartão vazio.
  const mensagens: MensagemGuardada[] = parsed.data.mensagens
    .filter((m) => m.texto.trim() || m.cartoes?.length)
    .map((m) => ({ papel: m.papel, texto: m.texto, ...(m.cartoes?.length ? { cartoes: m.cartoes as MensagemGuardada["cartoes"] } : {}) }));
  if (mensagens.length === 0) return NextResponse.json({ error: "Conversa inválida." }, { status: 400 });

  const conversa = await getConversasStore().salvar(c.me.email, c.id, tituloDaConversa(mensagens), mensagens);
  if (!conversa) return NextResponse.json({ error: NAO_ACHADA }, { status: 404 });
  return NextResponse.json({ conversa: { id: conversa.id, titulo: conversa.titulo, atualizadoEm: conversa.atualizadoEm } });
}

export async function DELETE(_req: Request, ctx: Ctx): Promise<NextResponse> {
  const c = await contexto(ctx);
  if (!c.ok) return c.erro;
  const ok = await getConversasStore().excluir(c.me.email, c.id);
  if (!ok) return NextResponse.json({ error: NAO_ACHADA }, { status: 404 });
  return NextResponse.json({ ok: true });
}
