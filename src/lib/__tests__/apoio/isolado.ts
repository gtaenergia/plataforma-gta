import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";

/**
 * Chama uma função do projeto num processo separado, com teto de memória e de
 * tempo. O teto de tempo é medido, e não fixo: quem testa lê antes um arquivo
 * comum e dá ao arquivo malicioso um múltiplo daquele tempo. Assim o teste não
 * depende da velocidade da máquina.
 */

export type Resultado<T> = { tipo: "ok"; ms: number; memoriaMb: number; valor: T } | { tipo: "tempo esgotado" } | { tipo: "sem memória" };

type Mensagem = { comecou: true } | { erro: string } | { ms: number; memoriaMb: number; valor: unknown };

export class ProcessoIsolado {
  private processo: ChildProcess | null = null;
  constructor(private memoriaMb: number) {}

  private abrir(): ChildProcess {
    if (this.processo) return this.processo;
    this.processo = fork(path.join(__dirname, "processo-isolado.cjs"), [], {
      execArgv: [`--max-old-space-size=${this.memoriaMb}`],
      serialization: "advanced",
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    return this.processo;
  }

  /**
   * `limiteMs` conta só a função: carregar o módulo fica de fora. `campo`: volta
   * só ele, quando o resultado inteiro não atravessa de um processo ao outro.
   */
  chamar<T>(modulo: string, funcao: string, args: unknown[], limiteMs = Infinity, campo?: string): Promise<Resultado<T>> {
    const processo = this.abrir();
    return new Promise((resolve, reject) => {
      let relogio: NodeJS.Timeout | undefined;
      const terminar = (fim: () => void) => {
        clearTimeout(relogio);
        processo.removeAllListeners("message");
        processo.removeAllListeners("exit");
        fim();
      };
      processo.on("message", (m: Mensagem) => {
        if ("comecou" in m) {
          if (Number.isFinite(limiteMs)) {
            relogio = setTimeout(() => {
              terminar(() => resolve({ tipo: "tempo esgotado" }));
              this.encerrar();
            }, limiteMs);
          }
        } else if ("erro" in m) terminar(() => reject(new Error(m.erro)));
        else terminar(() => resolve({ tipo: "ok", ms: m.ms, memoriaMb: m.memoriaMb, valor: m.valor as T }));
      });
      // O Node encerra o processo quando a memória passa do teto.
      processo.on("exit", () => {
        this.processo = null;
        terminar(() => resolve({ tipo: "sem memória" }));
      });
      processo.send({ modulo, funcao, args, campo });
    });
  }

  encerrar(): void {
    this.processo?.removeAllListeners();
    this.processo?.kill("SIGKILL");
    this.processo = null;
  }
}
