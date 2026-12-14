import { NextResponse } from "next/server";
import {
  TAMANHO_MAXIMO_RELATORIO,
  criarRelatorioSchema,
  podeExcluirRelatorio,
  podeVerRelatorio,
} from "@/lib/expediente/relatorios-gerados";
import { getRelatoriosStore } from "@/lib/expediente/relatorios-store";
import type { RelatorioSemana } from "@/lib/expediente/relatorio";
import { temPermissao } from "@/lib/rbac/resolve";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";

/** Quantos relatórios a consulta lê antes de filtrar pelo que a pessoa pode ver. */
const JANELA = 300;

/**
 * Os relatórios da semana já gerados que a pessoa pode ver (ver
 * `podeVerRelatorio`), do mais recente para o mais antigo. Cada item diz se ela
 * pode excluí-lo, para a tela não oferecer um botão que o servidor recusaria.
 */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const quem = { email: me.email, podeVerEquipe: await temPermissao(me, "tracker.ver_equipe"), admin: me.role === "admin" };
  const relatorios = (await getRelatoriosStore().list(JANELA))
    .filter((r) => podeVerRelatorio(r, quem))
    .map((r) => ({ ...r, podeExcluir: podeExcluirRelatorio(r, quem) }));
  return NextResponse.json({ relatorios });
}

/**
 * Guarda o relatório que acabou de ser gerado. O modelo vem pronto da tela —
 * ele é montado no navegador, no relógio de quem gera —; o servidor confere quem
 * pode guardar o quê e carimba quem gerou e quando.
 */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = criarRelatorioSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }
  const { semana, escopo, relatorio } = parsed.data;
  if (JSON.stringify(relatorio).length > TAMANHO_MAXIMO_RELATORIO) {
    return NextResponse.json({ error: "O relatório é grande demais para ser guardado." }, { status: 413 });
  }

  const pessoaEmail = escopo === "equipe" ? "" : (parsed.data.pessoaEmail || me.email).trim().toLowerCase();
  const alheio = escopo === "equipe" || pessoaEmail !== me.email.trim().toLowerCase();
  if (alheio && !(await temPermissao(me, "tracker.ver_equipe"))) {
    return NextResponse.json({ error: "Você não tem permissão para gerar o relatório de outras pessoas." }, { status: 403 });
  }

  const gravado = await getRelatoriosStore().create({
    semana,
    escopo,
    pessoaEmail,
    titulo: relatorio.titulo,
    alvo: relatorio.escopo,
    situacaoEm: relatorio.situacaoEm,
    arquivo: relatorio.arquivo,
    geradoPor: me.email,
    geradoPorNome: me.name,
    relatorio: relatorio as unknown as RelatorioSemana,
  });
  return NextResponse.json({ relatorio: { ...gravado, podeExcluir: true } }, { status: 201 });
}
