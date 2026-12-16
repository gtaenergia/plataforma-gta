/**
 * Instalação da plataforma como aplicativo (PWA) no celular.
 *
 * O item "Instalar aplicativo" do menu do usuário só aparece no navegador do
 * celular e some quando a plataforma já está aberta pelo app instalado. No
 * Android, o próprio sistema instala com um toque (evento
 * `beforeinstallprompt`). No iPhone não existe esse atalho: a instalação é
 * sempre pelo Safari, e o item mostra os passos.
 */

export type PlataformaInstalavel = "android" | "iphone-safari" | "iphone-outro";

/**
 * Navegadores do iPhone que não são o Safari: Chrome, Firefox, Edge, Opera,
 * o app do Google e os navegadores embutidos de Facebook, Instagram e LINE.
 */
const OUTRO_NAVEGADOR_IOS = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|GSA\/|FBAN|FBAV|Instagram|Line\//;

/**
 * Onde a instalação é possível, pelo user agent. Devolve `null` no computador,
 * onde o item não aparece.
 *
 * `toques` é o `navigator.maxTouchPoints`: o iPad com iPadOS 13 ou mais novo
 * se apresenta como Mac, e o toque é o que o separa de um Mac de verdade.
 */
export function plataformaInstalavel(ua: string, toques = 0): PlataformaInstalavel | null {
  if (/Android/i.test(ua)) return "android";
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && toques > 1);
  if (!ios) return null;
  return OUTRO_NAVEGADOR_IOS.test(ua) ? "iphone-outro" : "iphone-safari";
}

/** A plataforma já está aberta pelo app instalado, fora do navegador. */
export function abertaPeloApp(): boolean {
  if (typeof window === "undefined") return false;
  const iosInstalado = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iosInstalado || window.matchMedia("(display-mode: standalone)").matches;
}

/** O evento que o Chrome do Android dispara quando a plataforma pode ser instalada. */
export interface PedidoDeInstalacao extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export interface EstadoDaInstalacao {
  /** Pedido guardado para abrir a janela de instalação do Android. Só vale uma vez. */
  pedido: PedidoDeInstalacao | null;
  /** Instalada nesta visita: o item some sem esperar recarregar. */
  instalada: boolean;
}

let estado: EstadoDaInstalacao = { pedido: null, instalada: false };
const ESTADO_NO_SERVIDOR: EstadoDaInstalacao = { pedido: null, instalada: false };
const ouvintes = new Set<() => void>();

function mudar(novo: Partial<EstadoDaInstalacao>) {
  estado = { ...estado, ...novo };
  ouvintes.forEach((avisar) => avisar());
}

/*
 * Os ouvintes entram quando este módulo carrega, e não num efeito do React. O
 * Chrome dispara o `beforeinstallprompt` uma vez só, logo depois de carregar a
 * página; um efeito pode chegar tarde e perder o evento. O menu, por sua vez,
 * só monta quando é aberto.
 */
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    // Sem isto, o Chrome mostra por conta própria uma faixa "Adicionar à tela
    // inicial" no rodapé. A instalação fica no menu, quando a pessoa quiser.
    e.preventDefault();
    mudar({ pedido: e as PedidoDeInstalacao });
  });
  window.addEventListener("appinstalled", () => mudar({ pedido: null, instalada: true }));
}

export function assinarInstalacao(avisar: () => void): () => void {
  ouvintes.add(avisar);
  return () => ouvintes.delete(avisar);
}

export function estadoDaInstalacao(): EstadoDaInstalacao {
  return estado;
}

export function estadoDaInstalacaoNoServidor(): EstadoDaInstalacao {
  return ESTADO_NO_SERVIDOR;
}

/**
 * Abre a janela de instalação do Android. Devolve `false` quando não há pedido
 * guardado (outro navegador, ou o Chrome ainda não ofereceu), e aí quem chamou
 * mostra os passos pelo menu do navegador.
 */
export async function pedirInstalacao(): Promise<boolean> {
  const { pedido } = estado;
  if (!pedido) return false;
  // O pedido só pode ser usado uma vez: sai do estado antes de abrir.
  mudar({ pedido: null });
  await pedido.prompt();
  const { outcome } = await pedido.userChoice;
  if (outcome === "accepted") mudar({ instalada: true });
  return true;
}
