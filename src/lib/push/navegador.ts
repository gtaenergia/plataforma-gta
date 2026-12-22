/**
 * Registro deste aparelho para receber avisos — a parte que roda no navegador.
 */

/** As chaves do aparelho saem como ArrayBuffer; a API as recebe em base64url. */
function bytesParaBase64(buffer: ArrayBuffer | null): string {
  if (!buffer) return "";
  const bytes = new Uint8Array(buffer);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** "Chrome no Android" — só para a pessoa reconhecer o aparelho depois. */
function descreverAparelho(): string {
  const ua = navigator.userAgent;
  const navegador = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  const sistema = /Android/.test(ua) ? "Android" : /iPhone|iPad|iPod/.test(ua) ? "iPhone" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "Mac" : "";
  return sistema ? `${navegador} no ${sistema}` : navegador;
}

/** Grava a inscrição no servidor, em nome de quem está na sessão. */
export function registrarInscricao(inscricao: PushSubscription): Promise<Response> {
  return fetch("/api/push", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: inscricao.endpoint,
      p256dh: bytesParaBase64(inscricao.getKey("p256dh")),
      auth: bytesParaBase64(inscricao.getKey("auth")),
      aparelho: descreverAparelho(),
    }),
  });
}

async function inscricaoDesteAparelho(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return null;
  if (Notification.permission !== "granted") return null;
  const reg = await navigator.serviceWorker.getRegistration("/sw.js");
  return (await reg?.pushManager.getSubscription()) ?? null;
}

function mudarPausa(endpoint: string, pausar: boolean): Promise<Response> {
  return fetch("/api/push", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint, pausar }),
    signal: AbortSignal.timeout(4000),
  });
}

/** Esperas (ms) entre as tentativas de retomar os avisos. */
const NOVAS_TENTATIVAS = [1500, 5000];

/**
 * Retoma os avisos deste aparelho, se ele é da pessoa que está na sessão.
 * Devolve se eles estão mesmo ligados — só o servidor sabe.
 *
 * Sair, trocar a senha e ter a conta desativada suspendem os avisos no
 * servidor; o login seguinte os retoma por aqui, sem a pessoa fazer nada.
 * `insistir`: rede oscilando logo após o login não pode custar os avisos.
 */
export async function restaurarAvisosDesteAparelho({ insistir = true } = {}): Promise<boolean> {
  try {
    const inscricao = await inscricaoDesteAparelho();
    if (!inscricao) return false;
    for (const espera of [...(insistir ? NOVAS_TENTATIVAS : []), null]) {
      const r = await mudarPausa(inscricao.endpoint, false).catch(() => null);
      if (r && r.status < 500) return r.ok && (await r.json())?.ligado === true;
      if (espera !== null) await new Promise((seguir) => setTimeout(seguir, espera));
    }
  } catch {
    // Aviso é complemento: não pode atrapalhar a entrada de ninguém.
  }
  return false;
}

/**
 * Ao sair, os avisos param neste aparelho: num computador dividido, os de quem
 * saiu continuariam aparecendo para o próximo.
 */
export async function pausarAvisosDesteAparelho(): Promise<void> {
  try {
    const inscricao = await inscricaoDesteAparelho();
    if (inscricao) await mudarPausa(inscricao.endpoint, true);
  } catch {
    // Nem isto pode segurar a saída.
  }
}
