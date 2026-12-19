import { Fragment, type ReactNode } from "react";
import { blocosDoMarkdown, type BlocoMd, type ListaMd, type Trecho } from "@/lib/markdown/blocos";

/**
 * A prévia de um texto em Markdown (base de conhecimento da assistente). Desenha
 * os blocos de `blocosDoMarkdown` um a um — nunca HTML injetado.
 */

/** `semLinks`: texto que veio de fora (documento enviado pela equipe); o link vira texto com o endereço à vista, sem clique. */

function Trechos({ itens, semLinks }: { itens: Trecho[]; semLinks: boolean }): ReactNode {
  return itens.map((t, i) => {
    switch (t.tipo) {
      case "texto":
        return <Fragment key={i}>{t.texto}</Fragment>;
      case "codigo":
        return (
          <code key={i} className="rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.85em] dark:bg-slate-700">
            {t.texto}
          </code>
        );
      case "negrito":
        return <strong key={i} className="font-semibold text-gta-navy dark:text-slate-100"><Trechos itens={t.filhos} semLinks={semLinks} /></strong>;
      case "italico":
        return <em key={i}><Trechos itens={t.filhos} semLinks={semLinks} /></em>;
      case "link": {
        if (semLinks) {
          return (
            <Fragment key={i}>
              <Trechos itens={t.filhos} semLinks /> ({t.href})
            </Fragment>
          );
        }
        const externo = /^(https?:|mailto:)/i.test(t.href);
        return (
          <a key={i} href={t.href} className="text-gta-indigo underline dark:text-indigo-300" {...(externo ? { target: "_blank", rel: "noopener noreferrer" } : {})}>
            <Trechos itens={t.filhos} semLinks={semLinks} />
          </a>
        );
      }
    }
  });
}

function Linhas({ linhas, semLinks }: { linhas: Trecho[][]; semLinks: boolean }) {
  return linhas.map((l, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      <Trechos itens={l} semLinks={semLinks} />
    </Fragment>
  ));
}

function Lista({ lista, dentro = false, semLinks }: { lista: ListaMd; dentro?: boolean; semLinks: boolean }) {
  const Tag = lista.ordenada ? "ol" : "ul";
  const marcador = lista.ordenada ? "list-decimal" : dentro ? "list-[circle]" : "list-disc";
  return (
    <Tag className={`${dentro ? "mt-1" : "mt-2 first:mt-0"} space-y-1 pl-5 ${marcador}`} start={lista.ordenada && lista.inicio !== 1 ? lista.inicio : undefined}>
      {lista.itens.map((item, i) => (
        <li key={i}>
          <Trechos itens={item.trechos} semLinks={semLinks} />
          {item.sublista && <Lista lista={item.sublista} dentro semLinks={semLinks} />}
        </li>
      ))}
    </Tag>
  );
}

const TAMANHO_DO_TITULO = ["text-xl", "text-lg", "text-base", "text-sm", "text-sm", "text-sm"];

function Bloco({ b, semLinks }: { b: BlocoMd; semLinks: boolean }) {
  switch (b.tipo) {
    case "titulo": {
      const classe = `${TAMANHO_DO_TITULO[b.nivel - 1]} font-semibold text-gta-navy dark:text-slate-100 ${b.nivel <= 2 ? "mt-5" : "mt-4"} first:mt-0`;
      const conteudo = <Trechos itens={b.trechos} semLinks={semLinks} />;
      return b.nivel === 1 ? <h2 className={classe}>{conteudo}</h2> : b.nivel === 2 ? <h3 className={classe}>{conteudo}</h3> : <h4 className={classe}>{conteudo}</h4>;
    }
    case "paragrafo":
      return <p className="mt-2 first:mt-0"><Linhas linhas={b.linhas} semLinks={semLinks} /></p>;
    case "lista":
      return <Lista lista={b} semLinks={semLinks} />;
    case "citacao":
      return (
        <blockquote className="mt-2 border-l-4 border-slate-300 pl-3 text-slate-600 first:mt-0 dark:border-slate-600 dark:text-slate-300">
          <Linhas linhas={b.linhas} semLinks={semLinks} />
        </blockquote>
      );
    case "codigo":
      return <pre className="mt-2 overflow-x-auto rounded-lg bg-slate-100 p-3 font-mono text-xs first:mt-0 dark:bg-slate-900">{b.texto}</pre>;
    case "tabela":
      return (
        <div className="mt-2 overflow-x-auto first:mt-0">
          <table className="table-compacta w-full text-sm">
            <thead>
              <tr>{b.cabecalho.map((c, i) => <th key={i} className="text-left"><Trechos itens={c} semLinks={semLinks} /></th>)}</tr>
            </thead>
            <tbody>
              {b.linhas.map((l, i) => (
                <tr key={i}>{l.map((c, j) => <td key={j}><Trechos itens={c} semLinks={semLinks} /></td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "regua":
      return <hr className="my-4 border-slate-200 dark:border-slate-700" />;
  }
}

export function PreviaMarkdown({ texto, semLinks = false }: { texto: string; semLinks?: boolean }) {
  const blocos = blocosDoMarkdown(texto);
  if (blocos.length === 0) return <p className="hint">Nada para mostrar ainda.</p>;
  return <div className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{blocos.map((b, i) => <Bloco key={i} b={b} semLinks={semLinks} />)}</div>;
}
