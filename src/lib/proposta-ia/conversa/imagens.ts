import { ErroDeFigura } from "@/lib/docx/figuras";
import type { ImagemLida } from "../figuras";
import { formatoDaImagem, lerOriginal } from "./anexos";
import { getConversasStore } from "./store";

/**
 * Os bytes de uma imagem anexada à conversa de uma proposta, para pôr no
 * .docx. Confere que o anexo pertence à conversa ligada a `propostaId` — o id
 * da figura chega do navegador no /api/gerar e nunca pode apontar para o
 * arquivo de outra proposta.
 */
export async function lerImagemDoAnexo(propostaId: string, anexoId: string): Promise<ImagemLida> {
  const store = getConversasStore();
  const conversa = await store.porProposta(propostaId);
  const anexo = conversa ? await store.anexo(anexoId) : null;
  if (!conversa || !anexo || anexo.conversaId !== conversa.id) {
    throw new ErroDeFigura("A imagem da figura não pertence a esta proposta.");
  }
  if (anexo.leitura !== "imagem") throw new ErroDeFigura(`O anexo "${anexo.nome}" não é uma imagem.`);
  const bytes = await lerOriginal(anexo);
  const tipo = formatoDaImagem(bytes);
  if (!tipo) throw new ErroDeFigura(`A imagem "${anexo.nome}" não está em PNG, JPG ou GIF.`);
  return { bytes, tipo };
}
