import { NextResponse } from "next/server";
import { z } from "zod";
import { criarCliente } from "@/lib/assistente/cliente";
import {
  LIMITE_POR_HORA,
  MAX_CARACTERES_MENSAGEM,
  MAX_MENSAGENS,
  assistenteHabilitado,
  custoEstimadoUsd,
  type UsoDeTokens,
} from "@/lib/assistente/config";
import { responder, type MensagemDoChat } from "@/lib/assistente/conversa";
import { mensagemDoErro } from "@/lib/assistente/erros";
import { getUsoStore } from "@/lib/assistente/uso-store";
import { limitesDoDia } from "@/lib/expediente/regras";
import { hojeEmSaoPaulo } from "@/lib/expediente/referencia";
import { temPermissao } from "@/lib/rbac/resolve";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";
/** Uma pergunta com consultas leva alguns segundos por rodada; o teto dá folga sem deixar um pedido preso. */
export const maxDuration = 60;

const NAO_CONFIGURADO = "O assistente ainda não foi configurado.";

/**
 * A situação do assistente: se está ligado e, para o administrador, quanto já
 * foi usado no mês (uma ESTIMATIVA — a conta de verdade é a do Console da
 * Anthropic).
 */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!assistenteHabilitado()) return NextResponse.json({ habilitado: false });
  if (me.role !== "admin") return NextResponse.json({ habilitado: true });

  const inicioDoMes = limitesDoDia(`${hojeEmSaoPaulo().slice(0, 7)}-01`).desde;
  const resumo = await getUsoStore().resumoDesde(inicioDoMes);
  return NextResponse.json({
    habilitado: true,
    uso: { perguntas: resumo.perguntas, custoEstimadoUsd: Math.round(custoEstimadoUsd(resumo.tokens) * 100) / 100 },
  });
}

const corpoSchema = z.object({
  mensagens: z
    .array(
      z.object({
        papel: z.enum(["usuario", "assistente"]),
        // A resposta do assistente pode ser bem mais longa que uma pergunta.
        texto: z.string().trim().min(1).max(MAX_CARACTERES_MENSAGEM * 6),
      }),
    )
    .min(1)
    .max(200),
});

/**
 * A janela da conversa que vai ao modelo: as últimas mensagens, começando numa
 * pergunta. As mais antigas ficam de fora — a tela continua mostrando tudo, mas
 * cada mensagem reenviada é paga de novo a cada pergunta.
 */
function janela(mensagens: MensagemDoChat[]): MensagemDoChat[] {
  const recentes = mensagens.slice(-MAX_MENSAGENS);
  const primeira = recentes.findIndex((m) => m.papel === "usuario");
  return primeira <= 0 ? recentes : recentes.slice(primeira);
}

/**
 * Uma pergunta ao assistente. A resposta sai aos pedaços, um evento JSON por
 * linha (ver `Evento` em `lib/assistente/conversa.ts`), para a tela escrever
 * conforme o texto chega.
 */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!assistenteHabilitado()) return NextResponse.json({ error: NAO_CONFIGURADO }, { status: 503 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = corpoSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 422 });

  const mensagens = janela(parsed.data.mensagens);
  const ultima = mensagens[mensagens.length - 1];
  if (!ultima || ultima.papel !== "usuario") {
    return NextResponse.json({ error: "A conversa precisa terminar numa pergunta." }, { status: 422 });
  }
  if (ultima.texto.length > MAX_CARACTERES_MENSAGEM) {
    return NextResponse.json({ error: `A pergunta passa de ${MAX_CARACTERES_MENSAGEM.toLocaleString("pt-BR")} caracteres. Resuma e tente de novo.` }, { status: 422 });
  }

  const uso = getUsoStore();
  const umaHoraAtras = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  if ((await uso.contarDesde(me.email, umaHoraAtras)) >= LIMITE_POR_HORA) {
    return NextResponse.json(
      { error: `Você atingiu o limite de ${LIMITE_POR_HORA} perguntas por hora. Tente de novo mais tarde.` },
      { status: 429 },
    );
  }

  const quem = {
    email: me.email,
    nome: me.name,
    admin: me.role === "admin",
    podeVerEquipe: await temPermissao(me, "tracker.ver_equipe"),
    verFinanceiro: await temPermissao(me, "financeiro.ver"),
  };
  const registro = await uso.iniciar(me.email);
  const codificador = new TextEncoder();

  const corpo = new ReadableStream<Uint8Array>({
    async start(controle) {
      const enviar = (evento: unknown) => controle.enqueue(codificador.encode(`${JSON.stringify(evento)}\n`));
      let consumo: UsoDeTokens = { entrada: 0, saida: 0, cacheLeitura: 0, cacheEscrita: 0 };
      let rodadas = 0;
      try {
        // `req.signal`: quem fecha a conversa ou clica em Parar interrompe também o pedido ao modelo.
        for await (const evento of responder(mensagens, quem, { cliente: criarCliente(), sinal: req.signal })) {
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
          console.error("Assistente: a pergunta falhou —", e);
          enviar({ tipo: "erro", mensagem: mensagemDoErro(e, quem.admin).mensagem });
        }
      } finally {
        await uso.concluir(registro, consumo, rodadas).catch((e) => console.error("Assistente: uso não registrado —", e));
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
      // Sem isto, um proxy pode segurar a resposta inteira antes de entregá-la.
      "X-Accel-Buffering": "no",
    },
  });
}
