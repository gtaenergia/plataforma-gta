/**
 * Serviços de push dos navegadores.
 *
 * O endereço da inscrição vem do navegador da pessoa, e é para ele que o
 * SERVIDOR envia cada aviso. Aceitar qualquer URL faria a plataforma mandar
 * requisições para onde um usuário quisesse, e um endereço que aceita a conexão
 * e nunca responde prenderia quem depende do aviso.
 */
const EXATOS = new Set([
  "fcm.googleapis.com", // Chrome, Edge no Android, Opera, Samsung Internet, Brave
  "android.googleapis.com",
  "jmt17.google.com", // versões de teste do Chrome
]);
const SUFIXOS = [
  ".push.services.mozilla.com", // Firefox
  ".push.apple.com", // Safari e iPhone
  ".notify.windows.com", // Edge no Windows
];

export function enderecoDePushValido(endereco: string): boolean {
  try {
    const u = new URL(endereco);
    if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
    return EXATOS.has(u.hostname) || SUFIXOS.some((s) => u.hostname.endsWith(s));
  } catch {
    return false;
  }
}

/** Aparelhos por pessoa. Passou disso, sai o mais antigo. */
export const MAX_APARELHOS = 10;
