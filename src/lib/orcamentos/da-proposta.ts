import { getOrcamentoStore } from "./store";
import type { Orcamento, OrcamentoMeta } from "./types";
import type { Proposta } from "@/lib/propostas/types";
import { rotuloDoServico } from "@/lib/propostas/types";
import { getService } from "@/services/registry";
import { parseNumber } from "@/lib/format";

/**
 * Cria o orçamento de Aprovações a partir de uma proposta — ou devolve o que
 * já existe para ela (uma proposta tem um orçamento só). Usado pelo botão
 * "Enviar" de Propostas e pelo envio feito na conversa da proposta.
 */
export async function criarOrcamentoDaProposta(
  proposta: Proposta,
  quem: { email: string; name?: string },
): Promise<{ orcamento: Orcamento; reaberto: boolean }> {
  const store = getOrcamentoStore();

  // Evita duplicar: se já existe um orçamento para esta proposta, reabre-o.
  const existente = (await store.list()).find((o) => o.propostaId === proposta.id);
  if (existente) return { orcamento: existente, reaberto: true };

  const service = getService(proposta.serviceKey);
  const src = (proposta.formGerado ?? proposta.dados) as Record<string, unknown>;

  // Regenerável = o MESMO `src` que o gerar-docx usa valida contra o schema do serviço.
  // Além disso, tenta o texto final da forma de pagamento via mapper (Condições de pagamento).
  let regeneravel = false;
  let formaPagamento = typeof src.formaPagamento === "string" ? src.formaPagamento : undefined;
  let valor: number | undefined;
  try {
    if (service) {
      const parsedSrc = service.zodSchema.safeParse(src);
      regeneravel = parsedSrc.success;
      if (parsedSrc.success) {
        const data = service.map(parsedSrc.data).data as Record<string, unknown>;
        const fp = data.formaPagamento;
        if (typeof fp === "string" && fp.trim()) formaPagamento = fp;
        // valorTotal vem formatado (ex.: "R$ 1.234,56"); parseNumber devolve o número.
        const vt = parseNumber(data.valorTotal);
        if (vt > 0) valor = vt;
      }
    }
  } catch {
    regeneravel = false;
  }

  // Proposta manual não tem mapper para extrair o preço: o valor foi digitado
  // no cadastro e mora em `dados`. Sem isto o orçamento chegaria à aprovação
  // sem preço nenhum — justamente o número que decide a aprovação.
  if (valor === undefined && proposta.manual && typeof src.valor === "number" && src.valor > 0) {
    valor = src.valor;
  }

  const meta: OrcamentoMeta = {
    dataEmissao: typeof src.dataEmissao === "string" ? src.dataEmissao : undefined,
    validadeDias: typeof src.validadeDias === "number" ? src.validadeDias : undefined,
    formaPagamento,
    regeneravel,
  };
  // A avulsa e a proposta com IA não estão no registro de serviços: sem isto a
  // descrição levaria a chave crua ("outro", "proposta-ia").
  const rotulo = rotuloDoServico(proposta.serviceKey, { ...proposta.dados, ...src }, service?.label);
  const descricao = proposta.referencia ? `${rotulo} — ${proposta.referencia}` : rotulo;

  const novo = await store.create({
    cliente: proposta.cliente || "—",
    fonte: "interno",
    estacao: "rascunho",
    serviceKey: proposta.serviceKey,
    propostaId: proposta.id,
    descricao,
    meta,
    valor,
    expiraEm: null,
    criadoPor: quem.email,
    criadoPorNome: quem.name || quem.email,
  });
  return { orcamento: novo, reaberto: false };
}

/** Valor e dados de capa que o orçamento mostra, tirados do formulário que gerou o documento. */
export function valorEMetaDoForm(serviceKey: string, form: Record<string, unknown>): { valor?: number; formaPagamento?: string } {
  const service = getService(serviceKey);
  if (!service) return {};
  const parsed = service.zodSchema.safeParse(form);
  if (!parsed.success) return {};
  const data = service.map(parsed.data).data as Record<string, unknown>;
  const vt = parseNumber(data.valorTotal);
  const fp = typeof data.formaPagamento === "string" && data.formaPagamento.trim() ? data.formaPagamento : undefined;
  return { ...(vt > 0 ? { valor: vt } : {}), ...(fp ? { formaPagamento: fp } : {}) };
}
