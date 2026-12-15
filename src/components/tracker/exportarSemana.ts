/**
 * Exportação da semana do Expediente em PDF, no navegador. Carregado sob demanda
 * (import dinâmico no clique): o pdfmake e a montagem só descem para quem
 * exporta.
 *
 * Os dados são buscados de novo no clique, e não tirados da tela: o painel da
 * equipe carrega uma vez e não recarrega, e o arquivo tem de trazer o que foi
 * gravado até o instante da geração. As rotas já recusam (403) o que a pessoa
 * não pode ver.
 *
 * Todo relatório gerado fica guardado (`/api/expediente/relatorios`): a aba
 * Relatórios lista os já gerados e baixa de novo o PDF, redesenhado do modelo
 * guardado — a fotografia daquele instante, e não os dados de agora.
 */

import { buscarJson } from "@/components/crm/buscar";
import { somarDias } from "@/lib/capacidade/datas";
import { montarRelatorioSemana, type RelatorioSemana } from "@/lib/expediente/relatorio";
import { gerarRelatorioPdf } from "@/lib/expediente/relatorio-pdf";
import type { RelatorioGerado, RelatorioGeradoCompleto } from "@/lib/expediente/relatorios-gerados";
import type { AlteracaoPlano, DiaExpediente, Meta, PlanoSemana } from "@/lib/expediente/types";
import { ymdLocal } from "@/lib/tracker/dias";
import type { TimeEntry } from "@/lib/tracker/types";
import { resolvedorDeNomes, type DiretorioDeNomes } from "@/lib/users/nomes";

interface RespostaExpediente {
  metas: Meta[];
  dias: DiaExpediente[];
  semanas: PlanoSemana[];
  alteracoes: AlteracaoPlano[];
  participantes: string[];
}

let logoGta: string | null = null;
/** O logo do cabeçalho; "" se não vier uma imagem (o PDF sai sem ele, em vez de falhar). Só guarda o que deu certo. */
async function logo(): Promise<string> {
  if (logoGta) return logoGta;
  try {
    const res = await fetch("/brand/gta-logo.png");
    const blob = await res.blob();
    if (!res.ok || !blob.type.startsWith("image/")) return "";
    logoGta = await new Promise<string>((ok, erro) => {
      const r = new FileReader();
      r.onload = () => ok(String(r.result));
      r.onerror = () => erro(r.error);
      r.readAsDataURL(blob);
    });
    return logoGta;
  } catch {
    return "";
  }
}

/**
 * O pdfmake 0.2 não tem callback de erro no navegador: uma falha no layout vira
 * rejeição solta e a geração nunca termina. O prazo devolve o controle à tela.
 */
function comPrazo<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((ok, erro) => {
    const t = setTimeout(() => erro(new Error("Não foi possível gerar o PDF. Tente de novo.")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        ok(v);
      },
      (e) => {
        clearTimeout(t);
        erro(e);
      },
    );
  });
}

/** Nome de arquivo seguro, com os acentos: só saem os caracteres que o Windows recusa (como em `laudos/baixar.ts`). */
function nomeArquivo(base: string): string {
  const limpo = base
    .normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 150);
  return `${limpo || "Expediente"}.pdf`;
}

function baixar(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Um relatório da lista, com o que a rota diz que a pessoa pode fazer com ele. */
export type RelatorioDaLista = RelatorioGerado & { podeExcluir: boolean };

export interface PedidoDeRelatorio {
  /** A segunda-feira da semana, yyyy-mm-dd. */
  segunda: string;
  /** O e-mail de uma pessoa, ou "todos" (toda a equipe, uma seção por pessoa, depois do resumo). */
  usuario: string;
  nomeDe: (email: string) => string;
  tarefas: { id: string; titulo: string }[];
}

/** Busca os dados da semana e monta o modelo do relatório, medido até agora. */
async function montarRelatorio(opts: PedidoDeRelatorio): Promise<RelatorioSemana> {
  const agora = new Date();
  const { segunda, usuario } = opts;
  const ate = somarDias(segunda, 7);
  // Meia-noite local, como a tela pede os lançamentos (`useEntradas`).
  const inicio = new Date(`${segunda}T00:00:00`).toISOString();
  const fim = new Date(`${ate}T00:00:00`).toISOString();
  const q = encodeURIComponent(usuario);

  const equipe = usuario === "todos";
  const [dados, { entradas }, tarefas, usuarios] = await Promise.all([
    buscarJson<RespostaExpediente>(`/api/expediente?desde=${segunda}&ate=${ate}&usuario=${q}`),
    buscarJson<{ entradas: TimeEntry[] }>(`/api/tracker?desde=${encodeURIComponent(inicio)}&ate=${encodeURIComponent(fim)}&usuario=${q}`),
    // Nomes e tarefas também de novo: as listas da tela podem ter falhado ao
    // carregar. Se falharem aqui, valem as da tela.
    buscarJson<{ tasks?: { id: string; titulo: string }[] }>("/api/tarefas").then((d) => d.tasks ?? null, () => null),
    equipe
      ? buscarJson<DiretorioDeNomes>("/api/usuarios").then((d) => d, () => null)
      : Promise.resolve(null),
  ]);

  const nomes = resolvedorDeNomes(usuarios ?? {});
  const nomeDe = (email: string) => {
    const daTela = opts.nomeDe(email);
    return daTela !== email ? daTela : nomes(email) ?? email;
  };
  const pessoas = (equipe ? dados.participantes : [usuario])
    .map((email) => ({ email, nome: nomeDe(email) }))
    .sort((a, b) => (equipe ? a.nome.localeCompare(b.nome, "pt-BR") : 0));

  return montarRelatorioSemana({
    segunda,
    agora,
    hoje: ymdLocal(agora),
    escopo: equipe ? "equipe" : "pessoa",
    pessoas,
    dados,
    entradas,
    tarefas: tarefas ?? opts.tarefas,
  });
}

/**
 * Guarda o relatório gerado. Não segura o PDF: se a gravação falhar, o arquivo
 * sai do mesmo jeito, e quem chamou fica sabendo (null) para avisar que ele não
 * entrou na lista.
 */
async function registrar(opts: PedidoDeRelatorio, relatorio: RelatorioSemana): Promise<RelatorioDaLista | null> {
  try {
    const equipe = opts.usuario === "todos";
    const res = await fetch("/api/expediente/relatorios", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        semana: opts.segunda,
        escopo: equipe ? "equipe" : "pessoa",
        ...(equipe ? {} : { pessoaEmail: opts.usuario }),
        relatorio,
      }),
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.relatorio ? (data.relatorio as RelatorioDaLista) : null;
  } catch {
    return null;
  }
}

/**
 * Gera, guarda e baixa o PDF da semana. Devolve o registro guardado, ou null se
 * o PDF saiu mas não pôde ser guardado.
 */
export async function exportarSemanaPdf(opts: PedidoDeRelatorio): Promise<RelatorioDaLista | null> {
  const relatorio = await montarRelatorio(opts);
  // O PDF primeiro: o que não pôde ser desenhado não entra na lista.
  const blob = await comPrazo(gerarRelatorioPdf(relatorio, await logo()), 60_000);
  const guardado = await registrar(opts, relatorio);
  baixar(blob, nomeArquivo(relatorio.arquivo));
  return guardado;
}

/** Baixa de novo um relatório já gerado: o PDF é redesenhado do modelo guardado. */
export async function baixarRelatorioGerado(id: string): Promise<void> {
  const { relatorio } = await buscarJson<{ relatorio: RelatorioGeradoCompleto }>(`/api/expediente/relatorios/${id}`);
  const blob = await comPrazo(gerarRelatorioPdf(relatorio.relatorio, await logo()), 60_000);
  baixar(blob, nomeArquivo(relatorio.arquivo));
}
