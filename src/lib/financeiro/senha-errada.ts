import { FALHAS_LIVRES } from "@/lib/login/limite";
import type { User } from "@/lib/users/types";
import { alertarSocios } from "./alertas";
import { auditarSemFalhar } from "./auditoria";

/**
 * Senha errada de quem tem acesso ao Financeiro: fica na auditoria e, na quinta
 * seguida, todos que têm acesso recebem um alerta — alguém com a sessão de um
 * sócio na mão está tentando adivinhar a senha dele. Vale para o cadeado e para
 * a troca de senha: são duas portas para a mesma senha.
 */
export async function registrarSenhaErrada(me: User, req: Request, falhas: number, onde: "no Financeiro" | "na troca de senha"): Promise<void> {
  await auditarSemFalhar(me, req, { acao: "cadeado.falha", alvo: me.email, resumo: `Senha errada ${onde} (${falhas}ª seguida)`, antes: undefined, depois: undefined });
  if (falhas !== FALHAS_LIVRES + 1) return;
  await auditarSemFalhar(me, req, { acao: "cadeado.bloqueio", alvo: me.email, resumo: `${falhas} senhas erradas seguidas`, antes: undefined, depois: undefined });
  await alertarSocios(
    "Financeiro: senhas erradas em sequência",
    `Alguém errou a senha ${falhas} vezes seguidas ${onde}, na conta de ${me.name || me.email}. Se não foi essa pessoa, troque a senha dela agora.`,
    [me.email],
  );
}
