"use client";

import { useState } from "react";
import { Download } from "lucide-react";
import { fmtDiaMes, somarDias } from "@/lib/capacidade/datas";

/**
 * "Exportar PDF" da semana: o planejado de cada pessoa e o que foi feito até o
 * momento da geração. Fica na visão Semana (de uma pessoa) e no painel Toda a
 * equipe; na visão Dia não aparece — lá há campos sendo gravados ao sair deles,
 * e o arquivo poderia sair sem o último texto.
 */
export function BotaoExportarPdf({
  segunda, usuario, nomeDe, tarefas, desabilitado = false, className = "",
}: {
  /** A segunda-feira da semana, yyyy-mm-dd. */
  segunda: string;
  /** O e-mail da pessoa, ou "todos". */
  usuario: string;
  nomeDe: (email: string) => string;
  tarefas: { id: string; titulo: string }[];
  desabilitado?: boolean;
  className?: string;
}) {
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [aviso, setAviso] = useState("");
  const periodo = `${fmtDiaMes(segunda)} a ${fmtDiaMes(somarDias(segunda, 6))}`;
  // O nome acessível começa pelo texto visível, para o comando de voz achar o botão.
  const descricao =
    usuario === "todos"
      ? `Exportar PDF da semana de toda a equipe, de ${periodo}`
      : `Exportar PDF da semana de ${periodo}`;

  async function exportar() {
    setGerando(true);
    setErro(null);
    setAviso("Gerando o PDF…");
    try {
      const m = await import("./exportarSemana");
      await m.exportarSemanaPdf({ segunda, usuario, nomeDe, tarefas });
      setAviso("PDF gerado.");
    } catch (e) {
      console.error(e);
      setAviso("");
      setErro(e instanceof Error && e.message ? e.message : "Não foi possível gerar o PDF.");
    } finally {
      setGerando(false);
    }
  }

  return (
    <div className={`flex flex-col items-start gap-1 ${className}`}>
      <button
        type="button"
        className="btn-secondary"
        onClick={exportar}
        disabled={gerando || desabilitado}
        title={descricao}
        aria-label={descricao}
        aria-busy={gerando}
      >
        <Download className="h-4 w-4" aria-hidden /> {gerando ? "Gerando…" : "Exportar PDF"}
      </button>
      <span className="sr-only" aria-live="polite">{aviso}</span>
      {erro && (
        <p role="alert" className="text-xs text-red-700 dark:text-red-400">
          {erro}
        </p>
      )}
    </div>
  );
}
