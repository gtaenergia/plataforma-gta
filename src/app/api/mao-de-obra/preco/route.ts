import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissaoApi } from "@/lib/rbac/guards";
import { getConfigMaoDeObra } from "@/lib/mao-de-obra/config";
import { calcularComposicao } from "@/lib/mao-de-obra/motor";
import { linhaMaoDeObraSchema } from "@/lib/mao-de-obra/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Preço de um serviço cobrado por hora.
 *
 * Só com `financeiro.ver`. Já houve uma resposta reduzida, só com o preço, para
 * quem não tem a permissão — mas o preço de UMA hora de UMA função é o custo
 * dividido por uma taxa conhecida: bastava chamar com imposto e margem zero para
 * ler o R$/h que a rota dizia esconder. Preço por função e hora não tem como
 * sair sem entregar o custo.
 */

const corpoSchema = z.object({
  linhas: z.array(linhaMaoDeObraSchema).max(50),
  /** Ausentes = usa o padrão do catálogo. */
  imposto: z.coerce.number().min(0).max(0.99).optional(),
  margem: z.coerce.number().min(0).max(0.99).optional(),
});

export async function POST(req: Request) {
  const guard = await requirePermissaoApi("financeiro.ver");
  if ("error" in guard) return guard.error;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = corpoSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }

  const config = await getConfigMaoDeObra();
  const imposto = parsed.data.imposto ?? config.impostoPadrao;
  const margem = parsed.data.margem ?? config.margemPadrao;
  const composicao = calcularComposicao(parsed.data.linhas, config, { imposto, margem });

  if (composicao.impedimento) {
    return NextResponse.json({ impedimento: composicao.impedimento, precoCent: 0 });
  }

  return NextResponse.json({
    precoCent: composicao.precoCent,
    incompleta: composicao.incompleta,
    composicao: {
      custoCent: composicao.custoCent,
      impostoCent: composicao.impostoCent,
      lucroCent: composicao.lucroCent,
      markup: composicao.markup,
      imposto,
      margem,
      linhas: composicao.linhas.map((l) => ({
        funcaoId: l.linha.funcaoId,
        nome: l.funcao?.nome ?? "",
        horasTotais: l.horasTotais,
        custoCent: l.custoCent,
        incompleta: l.incompleta,
      })),
    },
  });
}
