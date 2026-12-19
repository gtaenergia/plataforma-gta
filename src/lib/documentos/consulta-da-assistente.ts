import { getDocumentosStore } from "./documentos-store";
import { getLeiturasStore } from "./leituras-store";
import { codigosDosDocumentos, naAssistente, type DocumentoNaAssistente, type ResumoDaLeitura } from "./na-assistente";

/**
 * O que a assistente lê dos documentos de Documentos (as regras estão em
 * `na-assistente.ts`): só os que existem em Documentos e têm a leitura pronta,
 * sem ter sido tirados da assistente pelo administrador. Separado da leitura
 * em si para a assistente não carregar o que só a leitura usa.
 */

/** A lista, sem o texto: é o que vai nas instruções a cada pergunta. */
export async function documentosDaAssistente(): Promise<DocumentoNaAssistente[]> {
  const [documentos, leituras] = await Promise.all([getDocumentosStore().list(), getLeiturasStore().listar()]);
  const prontas = new Map(leituras.filter(naAssistente).map((l) => [l.documentoId, l]));
  const presentes = documentos.filter((d) => prontas.has(d.id));
  const codigos = codigosDosDocumentos(presentes.map((d) => d.id));
  return presentes.map((d) => {
    const l = prontas.get(d.id)!;
    return { codigo: codigos.get(d.id)!, id: d.id, titulo: d.titulo, categoria: d.categoria, descricao: l.descricao, lidoEm: l.lidoEm };
  });
}

/** O texto de um documento da lista; `null` se ele saiu da assistente nesse meio-tempo. */
export async function textoDoDocumento(d: DocumentoNaAssistente): Promise<string | null> {
  const l = await getLeiturasStore().obter(d.id);
  return l && naAssistente(l) ? l.conteudo : null;
}

/**
 * Os textos já trazidos do banco, por documento e versão (a versão muda a cada
 * vez que o documento volta à fila, então um texto guardado nunca fica velho).
 * Poupa a busca de trazer todos os textos a cada pergunta. Com teto de tamanho:
 * passou, saem os mais antigos.
 */
const MAX_CARACTERES_GUARDADOS = 30_000_000;
const g = globalThis as unknown as { __gtaTextosDosDocumentos?: Map<string, { versao: string; conteudo: string }> };
const guardados = () => (g.__gtaTextosDosDocumentos ??= new Map());

function guardar(documentoId: string, versao: string, conteudo: string) {
  const mapa = guardados();
  mapa.delete(documentoId);
  mapa.set(documentoId, { versao, conteudo });
  let total = 0;
  for (const t of mapa.values()) total += t.conteudo.length;
  for (const [id, t] of mapa) {
    if (total <= MAX_CARACTERES_GUARDADOS) break;
    mapa.delete(id);
    total -= t.conteudo.length;
  }
}

/** Os documentos da lista com o texto, para a busca. */
export async function documentosComTexto(lista: DocumentoNaAssistente[]): Promise<(DocumentoNaAssistente & { conteudo: string })[]> {
  const store = getLeiturasStore();
  // As versões vêm da lista sem o texto; só os textos que mudaram (ou que esta função ainda não viu) vêm do banco.
  const versoes = new Map((await store.listar()).filter(naAssistente).map((l) => [l.documentoId, l.versao]));
  const mapa = guardados();
  const faltam = lista.filter((d) => versoes.has(d.id) && mapa.get(d.id)?.versao !== versoes.get(d.id)).map((d) => d.id);
  if (faltam.length) for (const l of await store.prontas(faltam)) guardar(l.documentoId, l.versao, l.conteudo);
  return lista.flatMap((d) => {
    const t = mapa.get(d.id);
    return t && t.versao === versoes.get(d.id) ? [{ ...d, conteudo: t.conteudo }] : [];
  });
}

/** Uma linha da seção Documentos do Conhecimento da assistente (Painel do administrador). */
export interface DocumentoNoPainel {
  id: string;
  titulo: string;
  categoria: string;
  nomeArquivo: string;
  /** `null` = ainda sem leitura (entra na fila na próxima conferência). */
  leitura: ResumoDaLeitura | null;
}

export async function documentosNoPainel(): Promise<DocumentoNoPainel[]> {
  const [documentos, leituras] = await Promise.all([getDocumentosStore().list(), getLeiturasStore().listar()]);
  const porId = new Map(leituras.map((l) => [l.documentoId, l]));
  return documentos
    .map((d) => ({ id: d.id, titulo: d.titulo, categoria: d.categoria, nomeArquivo: d.nomeArquivo, leitura: porId.get(d.id) ?? null }))
    .sort((a, b) => a.titulo.localeCompare(b.titulo, "pt-BR"));
}
