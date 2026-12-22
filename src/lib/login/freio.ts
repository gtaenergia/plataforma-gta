import { FALHAS_LIVRES, FALHAS_LIVRES_EMAIL, FALHAS_LIVRES_IP, chaveEmail, chaveIp, segundosRestantes } from "./limite";
import { getLoginLimiteStore, type LoginLimiteStore, type Reserva } from "./store";

/**
 * O freio de tentativas, pronto para usar em qualquer lugar que confira uma
 * senha: login, cadeado do Financeiro e troca de senha. Uma porta sem freio
 * anula as outras — a senha é a mesma em todas.
 *
 *     const freio = await reservarTentativa(contagensDoLogin(...));
 *     if (!freio.liberado) return 429 com freio.espera;
 *     if (!senhaConfere) return 401;      // a reserva fica contada como falha
 *     await freio.acertou();              // desfaz a reserva
 */

export interface Contagem {
  chave: string;
  /** Falhas toleradas antes da primeira espera. */
  livres: number;
  /**
   * O que acontece quando a senha está certa. `zerar`: esquece o histórico
   * (errou de dedo antes de lembrar). `devolver`: tira só esta tentativa —
   * zerar o IP deixaria quem tem uma conta válida apagar o próprio rastro.
   */
  aoAcertar: "zerar" | "devolver";
}

/** As contagens do login. A primeira é a da pessoa. */
export function contagensDoLogin(p: { email: string; ip: string; aparelho: string | null }): Contagem[] {
  const pessoa = `${chaveEmail(p.email)}|${p.aparelho ? `aparelho:${p.aparelho}` : chaveIp(p.ip)}`;
  return [
    { chave: pessoa, livres: FALHAS_LIVRES, aoAcertar: "zerar" },
    { chave: chaveIp(p.ip), livres: FALHAS_LIVRES_IP, aoAcertar: "devolver" },
    ...(p.aparelho ? [] : [{ chave: chaveEmail(p.email), livres: FALHAS_LIVRES_EMAIL, aoAcertar: "devolver" as const }]),
  ];
}

/**
 * As contagens de quem já está dentro e digita a senha de novo (cadeado do
 * Financeiro e troca de senha). As duas telas somam na MESMA contagem: errar
 * numa e continuar na outra não dá tentativas a mais.
 */
export function contagensDaSenhaDaConta(p: { email: string; ip: string }): Contagem[] {
  return [
    { chave: `fin:${chaveEmail(p.email)}`, livres: FALHAS_LIVRES, aoAcertar: "zerar" },
    { chave: `fin:${chaveIp(p.ip)}`, livres: FALHAS_LIVRES_IP, aoAcertar: "devolver" },
  ];
}

export type Freio =
  | { liberado: false; espera: number }
  | {
      liberado: true;
      /** Falhas seguidas na primeira contagem, já com esta tentativa. 0 = freio fora do ar. */
      falhas: number;
      acertou: () => Promise<void>;
    };

export async function reservarTentativa(
  contagens: readonly Contagem[],
  opcoes: { agora?: number; store?: LoginLimiteStore } = {},
): Promise<Freio> {
  const agora = opcoes.agora ?? Date.now();

  try {
    const store = opcoes.store ?? getLoginLimiteStore();
    const chaves = contagens.map((c) => c.chave);
    const esperaAtual = async () => {
      const estado = await store.ler(chaves);
      return Math.max(0, ...chaves.map((c) => segundosRestantes(estado.get(c)?.bloqueadoAteMs ?? 0, agora)));
    };

    // Já bloqueado: recusa sem contar. Insistir durante a espera não a aumenta,
    // e a pessoa trancada não gasta a cota do IP do escritório.
    const espera = await esperaAtual();
    if (espera > 0) return { liberado: false, espera };

    const reservas: { contagem: Contagem; reserva: Reserva }[] = [];
    for (const contagem of contagens) {
      const reserva = await store.reservar(contagem.chave, agora, contagem.livres);
      if (!reserva) {
        // Outra tentativa simultânea fechou a porta entre a leitura e a reserva.
        await Promise.all(reservas.map((r) => store.devolver(r.contagem.chave, r.reserva, r.contagem.livres)));
        return { liberado: false, espera: Math.max(1, await esperaAtual()) };
      }
      reservas.push({ contagem, reserva });
    }

    return {
      liberado: true,
      falhas: reservas[0]?.reserva.falhas ?? 0,
      acertou: async () => {
        await Promise.all(
          reservas.map(({ contagem: c, reserva }) =>
            c.aoAcertar === "zerar" ? store.limpar([c.chave]) : store.devolver(c.chave, reserva, c.livres),
          ),
        ).catch(() => undefined);
      },
    };
  } catch (e) {
    // Banco fora do ar não pode trancar a porta de todo mundo: segue sem freio.
    // A senha ainda é exigida.
    console.error("Freio de tentativas indisponível —", e);
    return { liberado: true, falhas: 0, acertou: async () => undefined };
  }
}
