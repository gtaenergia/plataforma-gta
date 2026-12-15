"use client";

import { useEffect, useMemo, useState } from "react";
import { BarChart3, CalendarDays, FileText, ListChecks } from "lucide-react";
import type { Task } from "@/lib/tasks/types";
import { AbaMetas, type Modo } from "./AbaMetas";
import { AbaDashboard } from "./AbaDashboard";
import { AbaRelatorios } from "./AbaRelatorios";
import { AbaCalendario } from "./AbaCalendario";
import type { Usuario } from "./comum";
import { podeTrocarDeVista } from "./pendencias";
import { resolvedorDeNomes, type PessoaNome } from "@/lib/users/nomes";

/**
 * Casca do Expediente: abas (Metas do dia / Dashboard / Relatórios /
 * Calendário) e o filtro de usuário, que vale para todas elas. Cada aba busca
 * os próprios dados no período que ela controla.
 *
 * Os lançamentos de horas não têm mais aba própria: ficam em Metas do dia, no
 * dia a que pertencem (ver `LancamentosDoDia`).
 */

type Aba = "metas" | "dashboard" | "relatorios" | "calendario";

const ABAS: { id: Aba; label: string; Icone: typeof ListChecks }[] = [
  { id: "metas", label: "Metas do dia", Icone: ListChecks },
  { id: "dashboard", label: "Dashboard", Icone: BarChart3 },
  { id: "relatorios", label: "Relatórios", Icone: FileText },
  { id: "calendario", label: "Calendário", Icone: CalendarDays },
];

export function TrackerBoard({
  meEmail, meNome, podeVerEquipe, usuarioInicial, diaInicial, visaoInicial,
}: {
  meEmail: string;
  meNome: string;
  podeVerEquipe: boolean;
  /** Vem do link do aviso de encerramento (`?usuario=`). */
  usuarioInicial?: string;
  /** Idem (`?dia=`). */
  diaInicial?: string;
  /** `?visao=semana` — o aviso de planejamento abre na semana. */
  visaoInicial?: Modo;
}) {
  const [aba, setAba] = useState<Aba>("metas");
  const [usuarioSelecionado, setUsuarioSelecionado] = useState(usuarioInicial ?? meEmail);
  const [tarefas, setTarefas] = useState<Task[]>([]);
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  /** Quem saiu da equipe: só para o nome no painel e no PDF ("Nome (Desativado)"). */
  const [desativados, setDesativados] = useState<PessoaNome[]>([]);

  // O aviso pode ser aberto com a tela já carregada: só a URL muda, e o
  // componente não remonta.
  useEffect(() => {
    if (usuarioInicial) {
      setUsuarioSelecionado(usuarioInicial);
      setAba("metas");
    }
  }, [usuarioInicial, diaInicial]);

  useEffect(() => {
    fetch("/api/tarefas").then((r) => r.json()).then((d) => setTarefas(d.tasks ?? [])).catch(() => {});
    // A lista de usuários só serve ao filtro de equipe e à coluna "Usuário".
    if (podeVerEquipe) {
      fetch("/api/usuarios")
        .then((r) => r.json())
        .then((d) => {
          setUsuarios(d.usuarios ?? []);
          setDesativados(d.desativados ?? []);
        })
        .catch(() => {});
    }
  }, [podeVerEquipe]);

  const nomeDe = useMemo(() => {
    const nome = resolvedorDeNomes({ usuarios, desativados });
    return (email: string) => (email === meEmail ? meNome : nome(email) ?? email);
  }, [usuarios, desativados, meEmail, meNome]);

  const mostrarUsuario = usuarioSelecionado !== meEmail;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        {/* Abas */}
        <div className="sem-barra-rolagem flex overflow-x-auto border-b border-slate-200 dark:border-slate-700">
          {ABAS.map(({ id, label, Icone }) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                // Trocar de aba desmonta a anterior: texto não gravado nela pede confirmação.
                if (aba !== id && !podeTrocarDeVista()) return;
                setAba(id);
              }}
              aria-current={aba === id ? "page" : undefined}
              /* `inline-flex` explícito: o `gap-1.5` dependia do `.toque`, que
                 só existe dentro da media query de dedo. No desktop a aba
                 ficava `display:block` — e o preflight do Tailwind torna todo
                 <svg> um bloco, então o ícone caía numa linha própria, colado
                 no rótulo, em vez de ficar ao lado dele. */
              className={`toque -mb-px inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-sm font-medium transition ${
                aba === id
                  ? "border-gta-indigo text-gta-indigo dark:border-indigo-400 dark:text-indigo-300"
                  /* `slate-600`: em `slate-500` a aba inativa ficava em 4,4:1
                     sobre o fundo claro, logo abaixo do mínimo — e aba é
                     navegação, não texto secundário. */
                  : "border-transparent text-slate-600 hover:border-slate-300 hover:text-gta-navy dark:text-slate-400 dark:hover:text-slate-200"
              }`}
            >
              <Icone className="h-4 w-4" aria-hidden />
              {label}
            </button>
          ))}
        </div>

        {podeVerEquipe && (
          <div className="shrink-0">
            <label className="sr-only" htmlFor="tracker-usuario">Usuário</label>
            <select
              id="tracker-usuario"
              className="field-input w-full sm:!w-auto"
              value={usuarioSelecionado}
              onChange={(e) => {
                if (podeTrocarDeVista()) setUsuarioSelecionado(e.target.value);
              }}
            >
              <option value={meEmail}>Eu ({nomeDe(meEmail)})</option>
              <option value="todos">Toda a equipe</option>
              {usuarios.filter((u) => u.email !== meEmail).map((u) => (
                <option key={u.email} value={u.email}>{u.name}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {aba === "metas" && (
        <AbaMetas
          meEmail={meEmail}
          meNome={meNome}
          usuarioSelecionado={usuarioSelecionado}
          tarefas={tarefas}
          onTarefaAlterada={(tarefa) => setTarefas((ts) => ts.map((x) => (x.id === tarefa.id ? tarefa : x)))}
          nomeDe={nomeDe}
          diaInicial={diaInicial}
          visaoInicial={visaoInicial}
          onVerPessoa={(email) => setUsuarioSelecionado(email)}
        />
      )}
      {aba === "dashboard" && <AbaDashboard usuarioSelecionado={usuarioSelecionado} />}
      {aba === "relatorios" && (
        <AbaRelatorios
          meEmail={meEmail}
          podeVerEquipe={podeVerEquipe}
          usuarioSelecionado={usuarioSelecionado}
          nomeDe={nomeDe}
          mostrarUsuario={mostrarUsuario}
          tarefas={tarefas}
        />
      )}
      {aba === "calendario" && (
        <AbaCalendario
          usuarioSelecionado={usuarioSelecionado}
          usuarios={usuarios}
          nomeDe={nomeDe}
          mostrarUsuario={mostrarUsuario}
        />
      )}
    </div>
  );
}
