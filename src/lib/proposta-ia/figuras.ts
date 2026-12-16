import { z } from "zod";

/**
 * As figuras que a conversa põe no documento da proposta (pedido do dono,
 * 16/12/2026): fotos e imagens que a pessoa ANEXOU e gráficos de colunas
 * montados a partir de números que ela deu. A IA não desenha nem inventa
 * imagem; só escolhe um anexo e escreve a legenda, ou monta um gráfico com
 * os números da conversa.
 *
 * O documento guarda só o id do anexo: os bytes são lidos do armazenamento da
 * própria conversa na hora de montar o .docx (ver `conversa/imagens.ts`). Uma
 * URL nunca entra aqui — o formData chega do navegador ao /api/gerar.
 *
 * Gráfico só de COLUNAS AGRUPADAS: é o tipo que a prévia na tela e o PDF já
 * redesenham em SVG (`lib/documento/grafico-docx.ts`). Outro tipo sairia como
 * caixa vazia fora do Word.
 */

export const MAX_FIGURAS = 12;
export const MAX_CATEGORIAS_GRAFICO = 24;
export const MAX_SERIES_GRAFICO = 4;

const legenda = z.string().trim().min(1, "Escreva a legenda da figura.").max(200);

export const figuraImagemSchema = z.object({
  id: z.string().min(1).max(40),
  tipo: z.literal("imagem"),
  /** Id do anexo da conversa (uma foto PNG ou JPG). */
  anexoId: z.string().uuid(),
  legenda,
  /** "inteira" ocupa a largura útil da página; "metade", metade dela. */
  largura: z.enum(["inteira", "metade"]).default("inteira"),
});

export const figuraGraficoSchema = z
  .object({
    id: z.string().min(1).max(40),
    tipo: z.literal("grafico"),
    titulo: z.string().trim().min(1).max(120),
    legenda,
    categorias: z.array(z.string().trim().min(1).max(40)).min(1).max(MAX_CATEGORIAS_GRAFICO),
    series: z
      .array(
        z.object({
          nome: z.string().trim().min(1).max(60),
          valores: z.array(z.number().finite()),
        }),
      )
      .min(1)
      .max(MAX_SERIES_GRAFICO),
    /** Unidade dos valores, para o eixo e a legenda ("kWh", "R$"). */
    unidade: z.string().trim().max(20).optional().default(""),
  })
  .refine((g) => g.series.every((s) => s.valores.length === g.categorias.length), {
    message: "Cada série precisa de um valor para cada categoria.",
  });

export const figuraSchema = z.union([figuraImagemSchema, figuraGraficoSchema]);
export const figurasSchema = z.array(figuraSchema).max(MAX_FIGURAS);

export type FiguraImagem = z.infer<typeof figuraImagemSchema>;
export type FiguraGrafico = z.infer<typeof figuraGraficoSchema>;
export type Figura = z.infer<typeof figuraSchema>;

/** Uma imagem lida do armazenamento, pronta para o .docx (PNG, JPG ou GIF). */
export interface ImagemLida {
  bytes: Buffer;
  tipo: "png" | "jpg" | "gif";
}

/** Quem monta o .docx recebe esta função para buscar os bytes de cada imagem. */
export type LerImagem = (anexoId: string) => Promise<ImagemLida>;
