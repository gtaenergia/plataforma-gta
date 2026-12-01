/**
 * Exportação da semana do Expediente em PDF, no navegador. Carregado sob demanda
 * (import dinâmico no clique): o pdfmake e a montagem só descem para quem
 * exporta.
 *
 * Os dados são buscados de novo no clique, e não tirados da tela: o painel da
 * equipe carrega uma vez e não recarrega, e o arquivo tem de trazer o que foi
 * gravado até o instante da geração. As rotas já recusam (403) o que a pessoa
 * não pode ver.
 */

import { buscarJson } from "@/components/crm/buscar";
import { somarDias } from "@/lib/capacidade/datas";
import { montarRelatorioSemana } from "@/lib/expediente/relatorio";
import { gerarRelatorioPdf } from "@/lib/expediente/relatorio-pdf";
import type { AlteracaoPlano, DiaExpediente, Meta, PlanoSemana } from "@/lib/expediente/types";
import { ymdLocal } from "@/lib/tracker/dias";
import type { TimeEntry } from "@/lib/tracker/types";

interface RespostaExpediente {
  metas: Meta[];
  dias: DiaExpediente[];
  semanas: PlanoSemana[];
  alteracoes: AlteracaoPlano[];
  participantes: string[];
  jornadas: Record<string, Record<string, number>>;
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

/**
 * Gera e baixa o PDF da semana. `usuario` = o e-mail de uma pessoa ou "todos"
 * (toda a equipe, uma seção por pessoa, depois do resumo).
 */
export async function exportarSemanaPdf(opts: {
  /** A segunda-feira da semana, yyyy-mm-dd. */
  segunda: string;
  usuario: string;
  nomeDe: (email: string) => string;
  tarefas: { id: string; titulo: string }[];
}): Promise<void> {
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
      ? buscarJson<{ usuarios?: { email: string; name: string }[] }>("/api/usuarios").then((d) => d.usuarios ?? null, () => null)
      : Promise.resolve(null),
  ]);

  const nomes = new Map((usuarios ?? []).map((u) => [u.email, u.name]));
  const nomeDe = (email: string) => {
    const daTela = opts.nomeDe(email);
    return daTela !== email ? daTela : nomes.get(email) ?? email;
  };
  const pessoas = (equipe ? dados.participantes : [usuario])
    .map((email) => ({ email, nome: nomeDe(email) }))
    .sort((a, b) => (equipe ? a.nome.localeCompare(b.nome, "pt-BR") : 0));

  const relatorio = montarRelatorioSemana({
    segunda,
    agora,
    hoje: ymdLocal(agora),
    escopo: equipe ? "equipe" : "pessoa",
    pessoas,
    dados,
    entradas,
    tarefas: tarefas ?? opts.tarefas,
  });
  const blob = await comPrazo(gerarRelatorioPdf(relatorio, await logo()), 60_000);
  baixar(blob, nomeArquivo(relatorio.arquivo));
}
