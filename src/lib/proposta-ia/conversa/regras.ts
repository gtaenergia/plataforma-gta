import { buildReference, formatBRL } from "@/lib/format";
import { COND_PADRAO } from "@/lib/condicoes-pagamento";
import { configuradorDoTipo, prefixoDoTipo, tipoDoCatalogo } from "../catalogo";
import { totalDosItens, type Rascunho } from "../estado";
import { validarRascunho, type RespostaDoModelo } from "../esquema";
import type { Conversa, DadosDaProposta, EstadoDaConversa, ResumoDaConversa } from "./tipos";

/**
 * As regras da conversa que não dependem de banco nem de rede: o título, o
 * que ainda falta perguntar, o documento que pode ser gravado e o formato que
 * o resto da plataforma (prévia, /api/gerar, Aprovações) já entende.
 */

export const VALIDADE_PADRAO = 20;

/** O engenheiro que o molde já trazia fixo: continua sendo o padrão de toda conversa nova (a pessoa troca dizendo outro). */
export const ENGENHEIRO_PADRAO = "Tito Alves Pereira";

/** Mensagens por pessoa, por hora: cada uma pode chamar o modelo várias vezes, e os créditos do mês são de todos. */
export const MENSAGENS_POR_HORA = 40;

const nnn = (n: number) => String(n).padStart(3, "0");

/** O ano da referência: o da data de emissão, quando dita; senão o ano em que a conversa abriu. */
/**
 * A referência GTA-ANO-CLIENTE-PREFIXO-NNN. Nula enquanto o cliente ou o
 * serviço não foram ditos. Depois do primeiro envio ela não muda mais
 * (decisão do dono, 16/12/2026): vale a que foi para Aprovações.
 */
export function referenciaDaConversa(c: Pick<Conversa, "ano" | "seq" | "estado">): string | null {
  if (c.estado.envio?.referencia) return c.estado.envio.referencia;
  const { clienteNome, tipoServico } = c.estado.dados;
  if (!clienteNome?.trim() || !tipoServico?.trim()) return null;
  // O ano é o da abertura, quando o número foi reservado (decisão do dono, 19/12/2026), e não o da data de emissão.
  return buildReference(prefixoDoTipo(tipoServico), clienteNome, c.seq, c.ano);
}

/** O título da conversa: a referência; antes dela, o número reservado. */
export function tituloDaConversa(c: Pick<Conversa, "ano" | "seq" | "estado">): string {
  return referenciaDaConversa(c) ?? `Nova proposta nº ${nnn(c.seq)}/${c.ano}`;
}

/** Os campos sem os quais o documento não sai, com o nome que a conversa usa para pedi-los. */
const ESSENCIAIS: { campo: keyof DadosDaProposta; rotulo: string }[] = [
  { campo: "clienteNome", rotulo: "o cliente" },
  { campo: "cidadeUf", rotulo: "a cidade/UF" },
  { campo: "tipoServico", rotulo: "o tipo de serviço" },
  { campo: "valorTotal", rotulo: "o valor da proposta" },
  { campo: "prazoExecucao", rotulo: "o prazo de execução" },
  { campo: "engenheiroResponsavel", rotulo: "o engenheiro responsável" },
];

const preenchido = (v: unknown) => (typeof v === "number" ? v > 0 : typeof v === "string" ? v.trim().length > 0 : v !== undefined && v !== null);

/** O que ainda falta para redigir o documento. Vazio = dá para redigir. */
export function faltando(dados: DadosDaProposta): string[] {
  return ESSENCIAIS.filter((e) => !preenchido(dados[e.campo])).map((e) => e.rotulo);
}

/** O configurador deste serviço, se houver; e se a pessoa ainda não respondeu à oferta. */
export function configuradorPendente(estado: EstadoDaConversa): string | null {
  const chave = estado.dados.tipoServico ? configuradorDoTipo(estado.dados.tipoServico) : undefined;
  if (!chave) return null;
  // Já enviada: as alterações seguem como revisão, e a oferta não volta sozinha.
  if (estado.envio) return null;
  const s = estado.configurador;
  // Recusado (ou aceito) para ESTE serviço: a pessoa já decidiu.
  if (s && s.chave === chave && s.situacao !== "oferecido") return null;
  return chave;
}

/**
 * Confere o texto que o modelo quer gravar no documento: as regras de sempre
 * (nada de menção a IA, de marcador, de markdown; título, objeto, itens e
 * prazo presentes) e o VALOR — a soma dos itens tem de ser o valor que a
 * pessoa disse. O documento nunca muda de preço por conta própria.
 */
export function conferirDocumento(
  entrada: RespostaDoModelo["proposta"],
  dados: DadosDaProposta,
): { ok: true; documento: Rascunho } | { ok: false; problemas: string[] } {
  const v = validarRascunho(entrada);
  if (!v.ok) return v;
  const valor = dados.valorTotal ?? 0;
  const soma = totalDosItens(v.rascunho.itens);
  if (valor > 0 && Math.abs(soma - valor) > 0.009) {
    return {
      ok: false,
      problemas: [
        `a soma dos itens (${formatBRL(soma)}) é diferente do valor da proposta (${formatBRL(valor)}). Distribua o valor informado pela pessoa nos itens; se ela disse um valor novo, registre-o antes com registrar_dados`,
      ],
    };
  }
  return { ok: true, documento: v.rascunho };
}

/**
 * O que vai em `proposta.dados` para uma proposta redigida na conversa: o
 * mesmo formato da Proposta com IA do formulário (estado.ts), para a prévia,
 * o /api/gerar, o histórico e Aprovações funcionarem sem exceção.
 */
export function dadosDaPropostaIa(c: Pick<Conversa, "ano" | "seq" | "estado">, hoje: string): Record<string, unknown> {
  const d = c.estado.dados;
  return {
    clienteNome: d.clienteNome?.trim() ?? "",
    cidadeUf: d.cidadeUf?.trim() ?? "",
    localAtividade: d.localAtividade?.trim() ?? "",
    engenheiroResponsavel: d.engenheiroResponsavel?.trim() ?? "",
    tipoServico: d.tipoServico?.trim() ?? "",
    valorTotal: d.valorTotal ?? 0,
    cond: d.cond ?? COND_PADRAO,
    prazoExecucao: d.prazoExecucao?.trim() || c.estado.documento?.prazoExecucao || "",
    validadeDias: d.validadeDias ?? VALIDADE_PADRAO,
    dataEmissao: d.dataEmissao ?? hoje,
    referenciaSeq: c.seq,
    referenciaAno: c.ano,
    ...(c.estado.envio?.referencia ? { referenciaFixa: c.estado.envio.referencia } : {}),
    descricao: "",
    anexos: [],
    ...(d.negociacaoId ? { negociacaoId: d.negociacaoId } : {}),
    ...(c.estado.documento ? { rascunho: c.estado.documento } : {}),
    conversa: [],
    figuras: c.estado.figuras,
  };
}

/** O resumo para listas. */
export function resumoDaConversa(c: Conversa): ResumoDaConversa {
  const tipo = c.estado.dados.tipoServico?.trim() ?? "";
  return {
    id: c.id,
    titulo: c.titulo,
    cliente: c.estado.dados.clienteNome?.trim() ?? "",
    servico: tipoDoCatalogo(tipo)?.label ?? tipo,
    ...(c.propostaId ? { propostaId: c.propostaId } : {}),
    enviada: Boolean(c.estado.envio),
    ...(c.estado.configurador?.situacao === "aceito" ? { noConfigurador: true } : {}),
    criadoPor: c.criadoPor,
    criadoPorNome: c.criadoPorNome,
    criadoEm: c.criadoEm,
    atualizadoEm: c.atualizadoEm,
  };
}

/** O documento mudou desde o último envio? (Então há uma revisão nova para mandar.) */
export function temRevisaoPendente(estado: EstadoDaConversa): boolean {
  return Boolean(estado.envio && estado.versaoDocumento > estado.envio.versaoEnviada);
}
