import { NextResponse } from "next/server";
import { getPropostaStore } from "@/lib/propostas/store";
import { SERVICO_IA } from "@/lib/propostas/types";
import { getOrcamentoStore } from "@/lib/orcamentos/store";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { sincronizarProposta } from "@/lib/proposta-ia/conversa/documento";
import { referenciaDaConversa } from "@/lib/proposta-ia/conversa/regras";
import { diaEmSaoPaulo } from "@/lib/expediente/regras";
import { updatePropostaSchema } from "@/lib/propostas/types";
import { manterSensiveis, redigirProposta } from "@/lib/propostas/dados-sensiveis";
import { temPermissao } from "@/lib/rbac/resolve";
import { negociacaoDaProposta } from "@/lib/crm/retorno";
import { getCurrentUser } from "@/lib/session";
import { comNumero, numeroDaProposta, numeroDosDados, reservarNumero } from "@/lib/propostas/numeracao";
import { aprovacaoDaConversa } from "@/lib/proposta-ia/conversa/aprovacao";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const guardada = await getPropostaStore().get(id);
  if (!guardada) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  const proposta = redigirProposta(guardada, await temPermissao(user, "financeiro.ver"));
  // Proposta de antes da contagem única: a tela abre com o número que vale (o da referência), não com o que sobrou nos dados.
  if (!proposta.manual && !numeroDosDados(proposta.dados)?.ano) {
    const n = numeroDaProposta(proposta);
    if (n) return NextResponse.json({ proposta: { ...proposta, dados: comNumero(proposta.serviceKey, proposta.dados ?? {}, n) } });
  }
  return NextResponse.json({ proposta });
}

export async function PATCH(req: Request, ctx: Ctx) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }
  const parsed = updatePropostaSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Dados inválidos.", issues: parsed.error.flatten() }, { status: 422 });
  }

  /*
   * O vínculo com a negociação do CRM sobrevive ao salvamento.
   *
   * Os 13 configuradores gravam `dados` INTEIRO a cada save — o objeto que eles
   * montam a partir do próprio formulário, que não conhece o CRM. Sem esta
   * costura, o primeiro "Salvar proposta" apagaria `negociacaoId` e o valor
   * nunca voltaria ao comercial.
   *
   * Aqui, e não em cada configurador: é uma regra de integração, e espalhá-la
   * por treze telas seria criar treze chances de esquecer.
   */
  const store = getPropostaStore();
  const verFinanceiro = await temPermissao(user, "financeiro.ver");
  let patch = parsed.data;
  if (patch.dados) {
    const anterior = await store.get(id);
    if (!anterior) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
    const vinculo = negociacaoDaProposta(patch.dados) ? null : negociacaoDaProposta(anterior.dados);
    if (vinculo) patch = { ...patch, dados: { ...patch.dados, negociacaoId: vinculo } };
    // Quem não vê o custo não o recebeu, e a tela dele o manda em branco: vale o guardado.
    if (!verFinanceiro) patch = { ...patch, dados: manterSensiveis(patch.dados ?? {}, anterior.dados) };
    /*
     * O número da proposta é da plataforma, não da tela: o configurador grava
     * o que tem no formulário, e o que ele tem é a previsão que viu ao abrir.
     * Vale o número guardado (na proposta de antes da contagem única, o da
     * referência, com o ano dela: gravado agora, a data de emissão não o muda
     * mais); o rascunho que nasceu sem número (os do CRM) recebe um agora.
     * Proposta registrada à mão tem a referência digitada e não passa por aqui.
     */
    if (!anterior.manual) {
      const n = numeroDaProposta(anterior) ?? (await reservarNumero());
      patch = { ...patch, dados: comNumero(anterior.serviceKey, patch.dados ?? {}, n) };
    }
  }

  const proposta = await store.update(id, patch);
  if (!proposta) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });
  return NextResponse.json({ proposta: redigirProposta(proposta, verFinanceiro) });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  const store = getPropostaStore();
  const proposta = await store.get(id);
  if (!proposta) return NextResponse.json({ error: "Proposta não encontrada." }, { status: 404 });

  // Em Aprovações, a aprovação aponta para esta proposta (o .docx da revisão, o aviso ao CRM): ela sai antes.
  const orc = (await getOrcamentoStore().list()).find((o) => o.propostaId === id);
  if (orc) {
    return NextResponse.json({ error: `A proposta está em Aprovações (${orc.referencia}). Exclua a aprovação antes.` }, { status: 409 });
  }

  const conversas = getConversasStore();
  const conversa = await conversas.porProposta(id);
  if (!conversa) {
    await store.remove(id);
    return NextResponse.json({ ok: true });
  }
  // O documento de uma conversa: excluir só a proposta a faria voltar na próxima gravação da conversa.
  if (proposta.serviceKey === SERVICO_IA) {
    return NextResponse.json({ error: "Esta proposta é o documento de uma conversa da Proposta com IA. Exclua pela conversa." }, { status: 409 });
  }
  // O rascunho que a conversa levou ao configurador: a conversa fica sem ele e pode seguir (redigir ou oferecer o configurador de novo).
  if (!(await conversas.travar(conversa.id, user.email, 60))) {
    return NextResponse.json({ error: "Há uma resposta sendo escrita na conversa desta proposta agora. Espere ela terminar e tente de novo." }, { status: 409 });
  }
  try {
    // Lida de novo com a trava: uma resposta pode ter mudado o estado depois da leitura acima.
    const atual = (await conversas.get(conversa.id)) ?? conversa;
    // A aprovação da conversa, de qualquer origem (o envio por ela, ou o botão de Propostas para a proposta dela), conferida já com a trava.
    const aprovacao = await aprovacaoDaConversa(atual);
    if (aprovacao) {
      return NextResponse.json({ error: `A proposta desta conversa está em Aprovações (${aprovacao.referencia}). Exclua a aprovação antes.` }, { status: 409 });
    }
    // O configurador acabou. O envio que sobrou (a aprovação dele foi excluída) sai se era deste rascunho; se era do
    // documento da conversa (a troca para o configurador de antes desta regra), fica: o reenvio sai com a mesma referência.
    const { configurador: _cfg, ...resto } = atual.estado;
    void _cfg;
    const { envio, ...semEnvio } = resto;
    const estado = envio && envio.referencia !== proposta.referencia ? resto : semEnvio;
    // A conversa se solta primeiro: se algo falhar depois, ela segue (o rascunho que ficar sai na próxima exclusão,
    // e o documento volta a ser proposta na próxima gravação dele).
    await conversas.desvincularProposta(atual.id, estado);
    await store.remove(id);
    // O documento que a conversa já tinha redigido volta a ser a proposta dela, com o mesmo número. Se a proposta
    // com IA dela ainda estiver em Propostas, sem conversa (a troca para o configurador de antes desta regra a deixava),
    // é ela que volta: assim o número não fica em dois registros.
    const { propostaId: _velha, ...semProposta } = atual;
    void _velha;
    let documento = null;
    if (estado.documento) {
      const referencia = referenciaDaConversa({ ...semProposta, estado });
      let antiga: string | undefined;
      for (const p of referencia ? await store.list() : []) {
        if (p.serviceKey === SERVICO_IA && p.referencia === referencia && !(await conversas.porProposta(p.id))) {
          antiga = p.id;
          break;
        }
      }
      documento = await sincronizarProposta({ ...semProposta, estado, ...(antiga ? { propostaId: antiga } : {}) }, user, diaEmSaoPaulo(new Date().toISOString()));
    }
    if (documento) await conversas.salvarEstado(atual.id, estado, documento.id);
    const nome = user.name || user.email;
    await conversas.acrescentar(conversa.id, {
      papel: "registro",
      autorEmail: user.email,
      autorNome: nome,
      texto: `${nome} excluiu em Propostas o rascunho do configurador. A proposta pode seguir aqui na conversa${documento ? ", a partir do documento já redigido," : ""} ou voltar ao configurador.`,
      anexos: [],
      cartoes: [],
    });
  } finally {
    await conversas.soltar(conversa.id, user.email);
  }
  return NextResponse.json({ ok: true });
}
