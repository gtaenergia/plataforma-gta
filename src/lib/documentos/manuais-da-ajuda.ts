import { getManuaisStore } from "@/lib/ajuda/manuais-store";
import { getDocumentosStore } from "./documentos-store";

/**
 * O painel Ajuda saiu do menu em 15/12/2026 (o dono o achou redundante com
 * Documentos). Os manuais em PDF que tinham sido enviados por ele PASSAM para
 * Documentos, na categoria abaixo — com o mesmo título, descrição, arquivo e
 * autor —, e saem da tabela antiga só depois de copiados.
 *
 * Roda na primeira listagem de Documentos de cada servidor; sem manual antigo,
 * não faz nada. É mover, e não copiar, de propósito: copiar a cada listagem
 * traria de volta o manual que alguém excluísse de Documentos.
 */
export const CATEGORIA_DOS_MANUAIS = "Manuais da plataforma";

const g = globalThis as unknown as { __gtaManuaisMovidos?: Promise<void> };

export async function moverManuaisDaAjuda(): Promise<number> {
  const manuais = getManuaisStore();
  const documentos = getDocumentosStore();
  const antigos = await manuais.list();
  if (antigos.length === 0) return 0;

  const existentes = await documentos.list();
  let movidos = 0;
  for (const m of antigos) {
    // Se uma rodada anterior copiou e não chegou a apagar, não copia de novo.
    const jaCopiado = existentes.some((d) => d.categoria === CATEGORIA_DOS_MANUAIS && d.titulo === m.titulo && d.tamanho === m.tamanho);
    if (!jaCopiado) {
      const bytes = await manuais.conteudo(m.id);
      if (!bytes) continue;
      await documentos.create({
        titulo: m.titulo,
        descricao: m.descricao,
        categoria: CATEGORIA_DOS_MANUAIS,
        nomeArquivo: m.nomeArquivo,
        bytes,
        enviadoPor: m.enviadoPor,
        enviadoPorNome: m.enviadoPorNome,
      });
    }
    await manuais.remove(m.id);
    movidos++;
  }
  return movidos;
}

/** Uma vez por servidor; a falha não derruba a listagem e é tentada de novo na próxima. */
export function garantirManuaisMovidos(): Promise<void> {
  if (!g.__gtaManuaisMovidos) {
    g.__gtaManuaisMovidos = moverManuaisDaAjuda()
      .then(() => undefined)
      .catch((e) => {
        g.__gtaManuaisMovidos = undefined;
        console.error("Documentos: não foi possível mover os manuais da Ajuda.", e);
      });
  }
  return g.__gtaManuaisMovidos;
}
