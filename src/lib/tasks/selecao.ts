import { estaVerificada, type Task } from "./types";

/**
 * Quais tarefas podem receber uma meta do dia ou um lançamento de horas.
 *
 * A Nova meta e o Apontamento faziam a mesma conta, cada um com a sua cópia, e
 * as duas tratavam "concluida" como o único fim. Com a verificação, a conclusão
 * tem duas etapas:
 *
 * - "Concluída (verificada)" (`concluida`) fica de fora: está encerrada;
 * - "Concluída" (`entregue`) continua oferecida, porque ainda pode receber
 *   horas de ajuste e virar meta enquanto não é verificada — mas vai para o fim
 *   da lista e com a marca, para ninguém tomar por trabalho em aberto.
 */
export function tarefasParaLancamento<T extends Pick<Task, "status" | "responsavel">>(
  tarefas: T[],
  email: string,
): { minhas: T[]; outras: T[] } {
  const eu = email.trim().toLowerCase();
  // `sort` é estável: dentro de cada grupo, a ordem original se mantém.
  const abertas = tarefas
    .filter((t) => !estaVerificada(t.status))
    .sort((a, b) => Number(a.status === "entregue") - Number(b.status === "entregue"));
  const minha = (t: T) => (t.responsavel ?? "").trim().toLowerCase() === eu;
  return { minhas: abertas.filter(minha), outras: abertas.filter((t) => !minha(t)) };
}

/** Título como aparece no seletor: a tarefa entregue diz que espera verificação. */
export function rotuloParaLancamento(t: Pick<Task, "titulo" | "status">): string {
  return t.status === "entregue" ? `${t.titulo} (aguardando verificação)` : t.titulo;
}
