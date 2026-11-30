import { notificar } from "@/lib/notificacoes/store";
import { temPermissao } from "@/lib/rbac/resolve";
import { users } from "@/lib/users/store";

/**
 * Leva o encerramento do expediente — e o planejamento da semana — a quem
 * acompanha a equipe. É o que antes era a planilha postada no grupo do WhatsApp.
 *
 * "Quem acompanha" é quem tem `tracker.ver_equipe`, a permissão que já dava
 * acesso às horas dos outros. Não existe cadastro de gestor direto de
 * propósito: um campo a mais para manter em cada usuário fica desatualizado na
 * primeira troca de equipe, e o aviso passa a cair em quem saiu.
 *
 * SOMENTE SERVIDOR (lê usuários e cargos). Devolve quantos avisos saíram.
 */
export async function avisarQuemAcompanha(
  remetenteEmail: string,
  aviso: { tipo: "expediente_encerrado" | "expediente_planejamento"; titulo: string; mensagem: string; link: string },
): Promise<number> {
  const remetente = remetenteEmail.trim().toLowerCase();
  const todos = await (await users()).list();
  let enviados = 0;
  for (const u of todos) {
    if (!u.active || u.email.trim().toLowerCase() === remetente) continue;
    if (!(await temPermissao(u, "tracker.ver_equipe"))) continue;
    // `notificar` é best-effort e nunca lança: um destinatário com problema não
    // deixa os demais sem o aviso.
    await notificar({ paraEmail: u.email, ...aviso });
    enviados++;
  }
  return enviados;
}
