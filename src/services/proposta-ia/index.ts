import { z } from "zod";
import type { ServiceModule } from "../types";
import { identZod, naoVazio } from "../_shared";
import { mapPropostaPadrao, TEMPLATE_SERVICOS } from "../_cpq/proposta";
import { parseNumber } from "@/lib/format";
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
 */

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
});
type Form = z.infer<typeof zodSchema>;

export const propostaIaService: ServiceModule = {
  key: SERVICO_IA,
  label: SERVICO_IA_LABEL,
  description: "Descreva o serviço e anexe arquivos; o texto da proposta é redigido no padrão da GTA para você revisar e ajustar.",
  referencePrefix: "PROP",
  validityDays: 20,
  usesConfigurator: true,
  templateFile: TEMPLATE_SERVICOS,
  formSchema: { sections: [] },
  zodSchema,
  map: (formData) => {
    const f = formData as Form;
    return mapPropostaPadrao({
      clienteNome: f.clienteNome,
      cidadeUf: f.cidadeUf,
      referenciaSeq: f.referenciaSeq,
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
  },
};
