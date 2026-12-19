import { z } from "zod";
import type { ServiceModule } from "../types";
import { identZod, naoVazio } from "../_shared";
import { mapPropostaPadrao } from "../_cpq/proposta";
import { parseNumber } from "@/lib/format";
import { aplicarFiguras, ErroDeFigura } from "@/lib/docx/figuras";
import { figurasSchema } from "@/lib/proposta-ia/figuras";
import { SERVICO_IA, SERVICO_IA_LABEL } from "@/lib/propostas/types";

/**
 * Proposta redigida com IA (ver lib/proposta-ia). O texto chega pronto da
 * redação; daqui em diante é igual aos configuradores que usam o molde padrão:
 * mesmo .docx, mesma geração, mesmo histórico, mesma aprovação.
 *
 * Duas diferenças, ambas no formData: o engenheiro responsável (o molde mostra
 * o padrão da empresa quando ele falta) e o prefixo da referência, que vem do
 * tipo de serviço escolhido — a referência diz do que a proposta trata, como
 * nas outras.
 *
 * Não entra na lista de serviços do registro (`SERVICES`): não é um serviço, é
 * outro jeito de montar a proposta de um.
 *
 * O molde é uma cópia do template-servicos com um bloco a mais, entre o
 * investimento e as condições gerais: o lugar das fotos e dos gráficos que a
 * conversa põe no documento (`figuras`). Sem figuras o bloco some e o papel sai
 * igual ao dos configuradores; com elas, o `posProcessar` as coloca ali (ver
 * lib/docx/figuras.ts). O molde dos configuradores não muda.
 */

export const TEMPLATE_PROPOSTA_IA = "src/services/_shared/template-proposta-ia.docx";

const itemSchema = z.object({
  descricao: z.string().trim().min(1),
  valor: z.string().default("0"),
  condicao: z.string().optional().default(""),
});

const zodSchema = z.object({
  ...identZod,
  localAtividade: z.string().optional().default(""),
  engenheiroResponsavel: z.string().trim().max(120).optional().default(""),
  prefixoReferencia: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{1,12}$/, "Prefixo de referência inválido"),
  titulo: naoVazio("Informe o título"),
  objeto: naoVazio("Informe o objeto"),
  prazoExecucao: naoVazio("Informe o prazo"),
  itens: z.array(itemSchema).min(1, "Ao menos um item de escopo").max(30),
  observacoes: z.array(z.string()).optional().default([]),
  /** Fotos e gráficos, na ordem do documento. Só ids e números: as imagens são lidas no servidor. */
  figuras: figurasSchema.optional().default([]),
  /**
   * A referência que foi para Aprovações (decisão do dono, 16/12/2026: depois
   * do envio ela não muda). As revisões saem com ela, mesmo que o nome do
   * cliente ou o tipo de serviço tenham sido corrigidos depois.
   */
  referenciaFixa: z.string().trim().regex(/^GTA-\d{4}-.+-\d+$/).optional(),
});
type Form = z.infer<typeof zodSchema>;

export const propostaIaService: ServiceModule = {
  key: SERVICO_IA,
  label: SERVICO_IA_LABEL,
  description: "Descreva o serviço e anexe arquivos; o texto da proposta é redigido no padrão da GTA para você revisar e ajustar.",
  referencePrefix: "PROP",
  validityDays: 20,
  usesConfigurator: true,
  templateFile: TEMPLATE_PROPOSTA_IA,
  formSchema: { sections: [] },
  zodSchema,
  map: (formData) => {
    const f = formData as Form;
    const r = mapPropostaPadrao({
      clienteNome: f.clienteNome,
      cidadeUf: f.cidadeUf,
      referenciaSeq: f.referenciaSeq,
      referenciaAno: f.referenciaAno,
      dataEmissao: f.dataEmissao,
      validadeDias: f.validadeDias,
      formaPagamento: f.formaPagamento,
      referencePrefix: f.prefixoReferencia,
      titulo: f.titulo,
      objeto: f.objeto,
      localAtividade: f.localAtividade,
      itens: f.itens.map((it) => ({ descricao: it.descricao, valor: parseNumber(it.valor) || null, condicao: it.condicao })),
      observacoes: f.observacoes ?? [],
      prazoExecucao: f.prazoExecucao,
      engenheiroResponsavel: f.engenheiroResponsavel,
    });
    // Abre o bloco {#temFiguras} do molde, onde o posProcessar põe as figuras.
    return {
      ...r,
      data: { ...r.data, temFiguras: (f.figuras ?? []).length > 0, ...(f.referenciaFixa ? { referencia: f.referenciaFixa } : {}) },
    };
  },
  posProcessar: async (docx, formData, { lerImagem }) => {
    const figuras = figurasSchema.parse((formData as { figuras?: unknown }).figuras ?? []);
    if (!figuras.length) return docx;
    // Gráfico sai só dos números do formData; foto precisa de quem a leia.
    const semLeitura = () => {
      throw new ErroDeFigura("As fotos do documento só podem ser lidas de uma proposta salva. Abra a proposta pelo histórico e gere o documento de novo.");
    };
    if (!lerImagem && figuras.some((f) => f.tipo === "imagem")) semLeitura();
    return aplicarFiguras(docx, figuras, lerImagem ?? (async () => semLeitura()));
  },
};
