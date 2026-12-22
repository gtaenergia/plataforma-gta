import webpush from "web-push";
import type { NovaNotificacao } from "../notificacoes/types";
import { payloadDe } from "./politica";
import { getPushStore } from "./store";
import { users } from "../users/store";

/**
 * Entrega das notificações push.
 *
 * Roda só em Node (o `web-push` cifra a mensagem com WebCrypto do servidor) —
 * nenhuma rota Edge pode importar este arquivo.
 */

/**
 * O `mailto:` do VAPID não é enfeite: é por onde o serviço de push avisa se a
 * aplicação estiver se comportando mal, antes de bloquear o remetente.
 */
const ASSUNTO_PADRAO = "mailto:gtaenergiago@gmail.com";

let configurado: boolean | null = null;
let motivo = "";

/**
 * Tira TODO espaço em branco, não só o das pontas.
 *
 * Uma chave VAPID é base64 url-safe: espaço, tabulação e quebra de linha nunca
 * são legítimos ali dentro. Mas o caminho até a variável de ambiente passa por
 * copiar e colar de terminal, e terminal quebra linha no meio de um texto de
 * 87 caracteres. Aconteceu na configuração desta plataforma: a chave chegou
 * partida ao meio e o `web-push` recusou com "must be a URL safe Base 64".
 *
 * `trim()` limpa as pontas e deixa passar o miolo — que é exatamente onde a
 * quebra cai. Como o caractere é sempre inválido, absorvê-lo aqui não esconde
 * erro nenhum: só evita que um detalhe de terminal derrube o recurso.
 */
function limpar(valor: string | undefined): string {
  return (valor ?? "").replace(/\s+/g, "");
}

/** `false` quando faltam as chaves — a plataforma segue funcionando sem push. */
function configurar(): boolean {
  if (configurado !== null) return configurado;
  const publica = limpar(process.env.VAPID_PUBLIC_KEY);
  const privada = limpar(process.env.VAPID_PRIVATE_KEY);
  const faltando = [
    !publica && "VAPID_PUBLIC_KEY",
    !privada && "VAPID_PRIVATE_KEY",
  ].filter(Boolean);
  if (faltando.length > 0) {
    motivo = `Faltam as variáveis ${faltando.join(" e ")}.`;
    configurado = false;
    return false;
  }
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT?.trim() || ASSUNTO_PADRAO, publica, privada);
    motivo = "";
    configurado = true;
    return true;
  } catch (e) {
    // `setVapidDetails` LANÇA com assunto sem `mailto:`, chave truncada na
    // cópia ou tamanho errado. Sem este catch a exceção sobe até a rota e
    // vira 500 — e a tela mostra "não configurado", escondendo justamente a
    // frase que diz o que está errado. Erro de digitação em variável de
    // ambiente tem que se apresentar, não se disfarçar.
    motivo = e instanceof Error ? e.message : "Configuração VAPID inválida.";
    console.error("Push: configuração inválida —", motivo);
    configurado = false;
    return false;
  }
}

export function pushDisponivel(): boolean {
  return configurar();
}

/**
 * Por que o push está indisponível, em uma frase. Vazio quando está tudo bem.
 * Não contém segredo: o `web-push` reclama do formato, nunca do valor da chave.
 */
export function motivoPushIndisponivel(): string {
  configurar();
  return motivo;
}

/**
 * Uma inscrição morre quando a pessoa desinstala o app, limpa os dados do
 * navegador ou revoga a permissão. O serviço de push responde 404 ou 410, e
 * essa é a ÚNICA hora em que dá para saber — não existe outro aviso. Sem
 * apagar aqui, a tabela cresce para sempre e cada notificação passa a gastar
 * uma ida à rede por aparelho fantasma.
 */
const MORTA = new Set([404, 410]);

/**
 * Quem espera por aqui é a aprovação de um orçamento ou o aviso diário: um
 * serviço que não responde não pode segurá-los. O `timeout` do `web-push` conta
 * só o tempo PARADO, e um servidor que pingasse um byte por vez o driblaria;
 * por isso o teto do envio inteiro.
 */
const TEMPO_LIMITE_MS = 10_000;

function comTempoLimite<T>(envio: Promise<T>): Promise<T> {
  let relogio: ReturnType<typeof setTimeout>;
  const teto = new Promise<never>((_, recusar) => {
    relogio = setTimeout(() => recusar(new Error("tempo esgotado")), TEMPO_LIMITE_MS);
  });
  return Promise.race([envio, teto]).finally(() => clearTimeout(relogio));
}

/**
 * O celular de quem saiu da empresa não recebe mais nada: a inscrição dele pode
 * ter ficado de antes de a desativação desligar os aparelhos.
 *
 * O alerta de segurança do Financeiro é exceção: ele vai de propósito para quem
 * ACABOU de ser desativado, que é quem precisa saber.
 */
async function podeReceber(n: NovaNotificacao): Promise<boolean> {
  if (n.tipo === "financeiro_seguranca") return true;
  try {
    return (await (await users()).getByEmail(n.paraEmail))?.active === true;
  } catch {
    return true; // cadastro fora do ar não pode calar os avisos
  }
}

/**
 * Envia para todos os aparelhos do destinatário.
 *
 * Best-effort, como o `notificar()`: push é efeito colateral, e falhar em
 * entregar um aviso nunca pode derrubar o fluxo que o originou.
 */
export async function enviarPush(n: NovaNotificacao): Promise<void> {
  try {
    if (!configurar()) return;
    const payload = payloadDe(n);
    if (!payload) return;

    const store = getPushStore();
    const inscricoes = await store.listPara(n.paraEmail);
    if (inscricoes.length === 0 || !(await podeReceber(n))) return;

    const corpo = JSON.stringify(payload);
    await Promise.all(
      inscricoes.map(async (i) => {
        try {
          await comTempoLimite(
            webpush.sendNotification(
              { endpoint: i.endpoint, keys: { p256dh: i.p256dh, auth: i.auth } },
              corpo,
              // TTL de um dia: um aviso de prazo não tem serventia na semana que
              // vem, e o serviço de push descarta sozinho se o aparelho não
              // voltar até lá.
              { TTL: 60 * 60 * 24, timeout: TEMPO_LIMITE_MS },
            ),
          );
        } catch (e) {
          const status = (e as { statusCode?: number })?.statusCode;
          if (status && MORTA.has(status)) {
            await store.remover(i.endpoint).catch(() => undefined);
            return;
          }
          console.error("Push: falha ao enviar —", status ?? e);
        }
      }),
    );
  } catch (e) {
    console.error("Push: falha geral —", e);
  }
}
