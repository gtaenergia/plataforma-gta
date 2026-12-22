import { alertarSocios } from "@/lib/financeiro/alertas";
import { auditarSemFalhar } from "@/lib/financeiro/auditoria";
import { desligarAvisosDe } from "@/lib/push/store";
import { users } from "./store";
import type { User } from "./types";

/**
 * Encerra as sessões de `alvo` em todos os aparelhos, sem trocar a senha. Vale
 * para "Sair de todos os aparelhos" (`quem` é a própria pessoa) e para "Encerrar
 * sessões", em Gerenciar usuários. O cadeado do Financeiro cai junto.
 *
 * As sessões caem PRIMEIRO: registro e alerta não podem atrasar, nem impedir,
 * que um aparelho perdido fique sem acesso.
 *
 * Qualquer administrador encerra as de um sócio, ao contrário de redefinir a
 * senha: aqui ninguém passa a entrar como ele. Mas todos ficam sabendo.
 */
export async function encerrarSessoesDe(alvo: User, quem: User, req: Request): Promise<User | null> {
  const atualizado = await (await users()).encerrarSessoes(alvo.id);
  if (!atualizado) return null;
  if (alvo.financeiro === true) {
    const propria = alvo.id === quem.id;
    const nome = quem.name || quem.email;
    await auditarSemFalhar(quem, req, {
      acao: "sessoes.encerradas",
      alvo: alvo.email,
      resumo: propria ? "Saiu de todos os aparelhos" : `encerrou as sessões de ${alvo.name}`,
      antes: undefined,
      depois: undefined,
    });
    await alertarSocios(
      "Financeiro: sessões encerradas",
      propria
        ? `${nome}, que tem acesso ao Financeiro, saiu de todos os aparelhos. Se não foi essa pessoa, verifique.`
        : `${nome} encerrou as sessões de ${alvo.name}, que tem acesso ao Financeiro, em todos os aparelhos.`,
      [alvo.email],
    );
  }
  await desligarAvisosDe(alvo.email); // depois do alerta, que vai também para os aparelhos do alvo
  return atualizado;
}
