import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getUsoStore, reservarUso } from "@/lib/assistente/uso-store";
import type { UsoDeTokens } from "@/lib/assistente/config";
import { ORIGEM_USO, propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { criarCliente, mensagemDoErro, NAO_CONFIGURADO } from "@/lib/proposta-ia/servidor";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { MENSAGENS_POR_HORA, faltando, temRevisaoPendente } from "@/lib/proposta-ia/conversa/regras";
import { cartaoPublico, novaMensagemSchema } from "@/lib/proposta-ia/conversa/tipos";
import { turno } from "@/lib/proposta-ia/conversa/turno";

export const runtime = "nodejs";
// Uma mensagem pode levar várias rodadas do modelo (perguntar, registrar, redigir, pôr figura).
export const maxDuration = 300;

type Ctx = { params: Promise<{ id: string }> };

/** A trava da conversa vale um pouco mais que a função: nunca duas respostas ao mesmo tempo. */
const TRAVA_S = 310;

/**
 * O que chegou depois da mensagem `depoisDe`: a tela pergunta de tempos em
 * tempos, para quem está com a conversa aberta ver o que os outros escrevem.
 */
export async function GET(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getConversasStore();
  const conversa = pareceId(id) ? await store.get(id) : null;
  if (!conversa) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });
  const depoisDe = Math.max(0, Number(new URL(req.url).searchParams.get("depoisDe")) || 0);
  const [mensagens, cartoes, anexos] = await Promise.all([store.mensagens(id, depoisDe), store.cartoes(id), store.anexos(id)]);
  return NextResponse.json({
    titulo: conversa.titulo,
    estado: conversa.estado,
    falta: faltando(conversa.estado.dados),
    revisaoPendente: temRevisaoPendente(conversa.estado),
    ocupada: conversa.ocupadaAte && new Date(conversa.ocupadaAte).getTime() > Date.now() ? { por: conversa.ocupadaPor } : null,
    mensagens,
    cartoes: cartoes.map(cartaoPublico),
    anexos: anexos.map(({ url: _u, blob: _b, texto: _t, fileId: _f, ...a }) => {
      void _u;
      void _b;
      void _t;
      void _f;
      return a;
    }),
  });
}

/**
 * Uma mensagem nova. A resposta volta aos pedaços (NDJSON, um evento por
 * linha) e é gravada no servidor ao fim — mesmo que a aba feche no meio.
 */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!propostaIaHabilitada()) return NextResponse.json({ error: NAO_CONFIGURADO }, { status: 503 });
  const { id } = await ctx.params;
  const store = getConversasStore();
  const conversa = pareceId(id) ? await store.get(id) : null;
  if (!conversa) return NextResponse.json({ error: "Conversa não encontrada." }, { status: 404 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = novaMensagemSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Mensagem inválida." }, { status: 422 });
  const { texto, anexos } = parsed.data;
  if (!texto && anexos.length === 0) return NextResponse.json({ error: "Escreva uma mensagem ou anexe um arquivo." }, { status: 422 });
  // O anexo precisa ser desta conversa: o id chega do navegador.
  const daConversa = new Set((await store.anexos(id)).map((a) => a.id));
  if (anexos.some((a) => !daConversa.has(a))) return NextResponse.json({ error: "Um dos anexos não é desta conversa." }, { status: 422 });

  const uso = getUsoStore(ORIGEM_USO);
  const registro = await reservarUso(uso, me.email, MENSAGENS_POR_HORA);
  if (!registro) {
    return NextResponse.json({ error: `Você atingiu o limite de ${MENSAGENS_POR_HORA} mensagens por hora. Tente de novo mais tarde.` }, { status: 429 });
  }
  if (!(await store.travar(id, me.email, TRAVA_S))) {
    // A mensagem não foi feita: não gasta a cota de quem a mandou.
    await uso.desfazer(registro);
    const atual = await store.get(id);
    return NextResponse.json({ error: "Há uma resposta sendo escrita nesta conversa agora. Espere ela terminar.", ocupadaPor: atual?.ocupadaPor ?? null }, { status: 409 });
  }

  const codificador = new TextEncoder();
  const quem = { email: me.email, nome: me.name || me.email };

  const corpo = new ReadableStream<Uint8Array>({
    async start(controle) {
      let aberto = true;
      const enviar = (evento: unknown) => {
        if (!aberto) return;
        try {
          controle.enqueue(codificador.encode(`${JSON.stringify(evento)}\n`));
        } catch {
          aberto = false;
        }
      };
      let consumo: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
      let rodadas = 0;
      try {
        // `req.signal`: quem clica em Parar ou fecha a aba interrompe também o pedido ao modelo.
        for await (const evento of turno({ conversaId: id, quem, texto, anexos, cliente: criarCliente(), sinal: req.signal })) {
          if (evento.tipo === "fim") {
            consumo = evento.uso;
            rodadas = evento.rodadas;
            enviar({ tipo: "fim" });
          } else {
            enviar(evento);
          }
        }
      } catch (e) {
        if (!req.signal.aborted) {
          console.error("Proposta em conversa: a mensagem falhou —", e);
          enviar({ tipo: "erro", mensagem: mensagemDoErro(e, me.role === "admin").mensagem });
        }
      } finally {
        await store.soltar(id, me.email).catch((e) => console.error("Proposta em conversa: a trava não foi solta —", e));
        await uso.concluir(registro, consumo, rodadas).catch((e) => console.error("Proposta em conversa: uso não registrado —", e));
        aberto = false;
        try {
          controle.close();
        } catch {
          // O navegador já fechou a conexão.
        }
      }
    },
  });

  return new Response(corpo, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
