import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { equipeComercial } from "@/lib/users/equipe";
import { equipeComDesativados } from "@/lib/users/diretorio";
import { users } from "@/lib/users/store";

export const runtime = "nodejs";

/**
 * Lista usuários ATIVOS (email + nome) — usado no seletor de responsáveis.
 *
 * `?equipe=comercial` devolve só quem está marcado como comercial: é a lista
 * dos seletores do CRM. Operações continua pedindo sem o parâmetro, porque ali
 * o responsável é quem executa — e o pedido de proposta feito DE DENTRO do CRM
 * também, pelo mesmo motivo.
 *
 * `desativados` traz o nome de quem foi desativado ou excluído, só para as
 * telas mostrarem "Nome (Desativado)" no que a pessoa fez (ver
 * `resolvedorDeNomes`). Não entra em seletor nenhum.
 */
export async function GET(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  const store = await users();
  const todos = await store.list();
  const { usuarios, desativados } = await equipeComDesativados();

  if (new URL(req.url).searchParams.get("equipe") === "comercial") {
    const equipe = equipeComercial(todos);
    return NextResponse.json({ usuarios: equipe.usuarios, equipeMarcada: equipe.marcada, desativados });
  }

  return NextResponse.json({ usuarios, desativados });
}
