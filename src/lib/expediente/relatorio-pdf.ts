/**
 * A semana do Expediente → PDF (pdfmake, no navegador). O conteúdo vem pronto de
 * `montarRelatorioSemana`; aqui só o desenho. `definicaoRelatorioPdf` é pura e
 * roda também em Node (testes); `gerarRelatorioPdf` carrega o pdfmake sob
 * demanda — ele só desce quando alguém clica em exportar.
 *
 * Como nos laudos (`engenharia/laudos/pdf.ts`): nó do pdfmake nunca é
 * reaproveitado entre itens — ele grava medidas dentro do objeto ao fazer o
 * layout, e um nó repetido desanda a paginação. Por isso tudo é criado por
 * função, a cada uso.
 *
 * E nada de bloco inquebrável em conteúdo de altura livre: no pdfmake 0.2.23,
 * um bloco `unbreakable` (ou linha com `dontBreakRows`, ou cabeçalho com
 * `keepWithHeaderRows`) mais alto que a página é DESCARTADO, sem erro — o dia
 * com observações longas sumia do arquivo. Só as tabelas de resumo, de textos
 * curtos, ficam com as linhas inteiras.
 */

import type { CelulaEquipe, DiaRelatorio, Indicador, RelatorioSemana, SecaoPessoa, Selo, TomRelatorio } from "./relatorio";

type No = Record<string, unknown>;

const COR = {
  navy: "#1A2F4A",
  texto: "#1F2937",
  cinza: "#64748B",
  cinzaClaro: "#F1F4F8",
  cabecalho: "#F7F9FB",
  zebra: "#FAFBFC",
  borda: "#D8DEE8",
  linha: "#E2E8F0",
  laranja: "#F26522",
  infoFundo: "#EAF1FB",
  azul: "#2E6DB4",
};

const TOM: Record<TomRelatorio, { fundo: string; cor: string }> = {
  ok: { fundo: "#DFF3E6", cor: "#1E8A4C" },
  alerta: { fundo: "#FEF3C7", cor: "#B45309" },
  falha: { fundo: "#FBE3E3", cor: "#C62828" },
  info: { fundo: "#ECEBFC", cor: "#4F46B8" },
  neutro: { fundo: "#F1F4F8", cor: "#475569" },
};

const PAGINA = { w: 595.28, h: 841.89 };
const MARGEM = { l: 40, t: 66, r: 40, b: 50 };
const LARGURA = PAGINA.w - MARGEM.l - MARGEM.r;
const PAD = 5;

/** Larguras de coluna proporcionais aos pesos, já descontado o espaçamento interno. */
function larguras(pesos: number[]): number[] {
  const util = LARGURA - pesos.length * PAD * 2 - 1;
  const soma = pesos.reduce((s, p) => s + p, 0);
  return pesos.map((p) => (p / soma) * util);
}

const selo = (s: Selo, tamanho = 7.5): No => ({
  text: [{ text: ` ${s.texto} `, background: TOM[s.tom].fundo, color: TOM[s.tom].cor, fontSize: tamanho, bold: true }],
});

const vazio = (texto = "—"): No => ({ text: texto, color: COR.cinza });

const layoutTabela = (): No => ({
  hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0 : i === 1 ? 1 : 0.5),
  vLineWidth: () => 0,
  hLineColor: (i: number) => (i === 1 ? COR.navy : COR.linha),
  fillColor: (i: number) => (i === 0 ? COR.cabecalho : i % 2 === 0 ? COR.zebra : null),
  paddingLeft: () => PAD,
  paddingRight: () => PAD,
  paddingTop: () => 4,
  paddingBottom: () => 4,
});

function tabela(cabecalho: string[], linhas: No[][], pesos: number[], { inteiras = false } = {}): No {
  return {
    table: {
      headerRows: 1,
      ...(inteiras ? { dontBreakRows: true, keepWithHeaderRows: 1 } : {}),
      widths: larguras(pesos),
      body: [cabecalho.map((t) => ({ text: t.toUpperCase(), fontSize: 6.5, bold: true, color: COR.cinza, characterSpacing: 0.3 })), ...linhas],
    },
    layout: layoutTabela(),
    fontSize: 8,
    margin: [0, 0, 0, 8],
  };
}

const h1 = (texto: string, quebra: boolean): No => ({
  stack: [
    { text: texto, fontSize: 16, bold: true, color: COR.navy },
    { canvas: [{ type: "line", x1: 0, y1: 3, x2: 60, y2: 3, lineWidth: 2, lineColor: COR.laranja }] },
  ],
  margin: [0, 0, 0, 8],
  ...(quebra ? { pageBreak: "before" } : {}),
});

// headlineLevel: o título não fica sozinho no pé da página (ver pageBreakBefore).
const h2 = (texto: string): No => ({ text: texto, fontSize: 11.5, bold: true, color: COR.navy, margin: [0, 12, 0, 6], headlineLevel: 1 });

const paragrafo = (texto: string, extra: No = {}): No => ({ text: texto, fontSize: 9, lineHeight: 1.2, margin: [0, 0, 0, 6], ...extra });

const nota = (texto: string): No => ({
  table: {
    widths: ["*"],
    body: [[{ text: texto, fontSize: 8.5, color: COR.navy, margin: [4, 3, 4, 3] }]],
  },
  layout: {
    hLineWidth: () => 0,
    vLineWidth: (i: number) => (i === 0 ? 3 : 0),
    vLineColor: () => COR.azul,
    fillColor: () => COR.infoFundo,
  },
  margin: [0, 0, 0, 8],
});

function indicadores(lista: Indicador[]): No {
  return {
    columns: lista.map((i) => ({
      width: "*",
      table: {
        widths: ["*"],
        body: [
          [
            {
              stack: [
                { text: i.rotulo, fontSize: 7, color: COR.cinza },
                { text: i.valor, fontSize: 14, bold: true, color: i.tom ? TOM[i.tom].cor : COR.navy, margin: [0, 2, 0, 1] },
                ...(i.sub ? [{ text: i.sub, fontSize: 7, color: COR.cinza }] : []),
              ],
              margin: [4, 3, 4, 3],
            },
          ],
        ],
      },
      layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => COR.cinzaClaro },
    })),
    columnGap: 8,
    margin: [0, 2, 0, 10],
  };
}

/** A meta com as marcas embaixo: tarefa, reprogramação, "Não planejada"... */
const textoMeta = (descricao: string, marcas: string[], riscada = false): No => ({
  stack: [
    { text: descricao, color: riscada ? COR.cinza : COR.texto, decoration: riscada ? "lineThrough" : undefined },
    ...marcas.map((m) => ({ text: m, fontSize: 7, color: COR.cinza })),
  ],
});

const celulaEquipe = (c: CelulaEquipe): No =>
  c.tom
    ? { stack: [selo({ texto: c.texto, tom: c.tom }, 7), ...(c.detalhe ? [{ text: c.detalhe, fontSize: 7, color: COR.cinza, margin: [0, 1, 0, 0] }] : [])] }
    : c.detalhe
      ? { stack: [{ text: "Sem metas", fontSize: 7.5, color: COR.cinza }, { text: c.detalhe, fontSize: 7, color: COR.cinza, margin: [0, 1, 0, 0] }] }
      : vazio(c.texto || "—");

// ------------------------------------------------------------------ seções

function resumoEquipe(r: RelatorioSemana): No[] {
  const e = r.equipe!;
  const out: No[] = [h2("Resumo da equipe"), indicadores(e.indicadores)];
  out.push(h2("Por pessoa"));
  out.push(
    tabela(
      ["Pessoa", "Planejamento", "Planejadas", "Concluídas", "Cumprimento", "Horas apontadas", "Dias encerrados"],
      e.linhas.map((l) => [
        { text: l.nome, bold: true, color: COR.navy },
        celulaEquipe(l.planejamento),
        { text: l.planejadas, alignment: "center" },
        { text: l.concluidas, alignment: "center" },
        { text: l.cumprimento },
        { text: l.horas },
        { text: l.diasEncerrados, alignment: "center" },
      ]),
      [17, 19, 10, 10, 13, 19, 10],
      { inteiras: true },
    ),
  );
  if (e.dias.length) {
    out.push(h2("Situação por dia"));
    out.push(
      tabela(
        ["Pessoa", ...e.dias.map((d) => d.rotulo)],
        e.situacao.map((s) => [{ text: s.nome, bold: true, color: COR.navy }, ...s.celulas.map((c) => celulaEquipe(c))]),
        [22, ...e.dias.map(() => (78 / e.dias.length))],
        { inteiras: true },
      ),
    );
  }
  if (e.pendentes.length) {
    out.push(h2("Pendentes de dias passados"));
    out.push(paragrafo("Metas cujo último dia já passou sem resultado indicado.", { fontSize: 8, color: COR.cinza }));
    out.push(
      tabela(
        ["Pessoa", "Dia", "Meta", "Situação"],
        e.pendentes.map((a) => [
          { text: a.nome, bold: true, color: COR.navy },
          { text: a.dia },
          textoMeta(a.descricao, []),
          selo(a.selo),
        ]),
        [18, 16, 50, 16],
      ),
    );
  }
  return out;
}

function cabecalhoDia(d: DiaRelatorio): No {
  const direita = [d.horario, d.horas].filter(Boolean).join(" · ");
  return {
    table: {
      widths: ["*", "auto"],
      body: [
        [
          { text: [{ text: d.rotulo, bold: true, color: COR.navy, fontSize: 9.5 }, ...(d.situacao ? [{ text: "   " }, ...(selo(d.situacao).text as No[])] : [])] },
          { text: direita, fontSize: 7.5, color: COR.cinza, alignment: "right", margin: [0, 1.5, 0, 0] },
        ],
      ],
    },
    layout: {
      hLineWidth: () => 0,
      vLineWidth: () => 0,
      fillColor: () => COR.cinzaClaro,
      paddingLeft: () => 6,
      paddingRight: () => 6,
      paddingTop: () => 4,
      paddingBottom: () => 4,
    },
    margin: [0, 4, 0, 3],
    headlineLevel: 1,
  };
}

function dia(d: DiaRelatorio): No[] {
  const partes: No[] = [cabecalhoDia(d)];
  if (d.justificativa) partes.push({ text: `Justificativa de horário: ${d.justificativa}`, fontSize: 7.5, italics: true, color: COR.cinza, margin: [6, 0, 0, 3] });
  if (!d.metas.length && !d.saidas.length) {
    partes.push({ text: "Nenhuma meta registrada.", fontSize: 8, color: COR.cinza, margin: [6, 0, 0, 6] });
  } else {
    partes.push(
      tabela(
        ["Meta", "Horas", "Realizado", "Observação", "Plano de ação"],
        [
          ...d.metas.map((m) => [
            textoMeta(m.descricao, m.marcas, m.cancelada),
            { text: m.horas, color: m.horas === "—" ? COR.cinza : COR.texto },
            selo(m.selo),
            m.observacao ? { text: m.observacao } : vazio(),
            m.planoAcao ? { text: m.planoAcao } : vazio(),
          ]),
          ...d.saidas.map((s) => [
            { text: s.descricao, color: COR.cinza },
            { text: s.texto, colSpan: 4, fontSize: 7.5, italics: true, color: COR.cinza },
            {},
            {},
            {},
          ]),
        ],
        [33, 9, 13, 24, 21],
      ),
    );
  }
  // Sem bloco inquebrável (ver o topo do arquivo): o dia pode continuar na página
  // seguinte, e o cabeçalho não fica sozinho no pé dela (pageBreakBefore).
  return partes;
}

function secaoPessoa(s: SecaoPessoa, comTitulo: boolean, quebra: boolean): No[] {
  const out: No[] = [];
  if (comTitulo) out.push(h1(s.nome, quebra));
  out.push(paragrafo(s.planejamento, { color: COR.cinza }));
  out.push(indicadores(s.indicadores));
  if (s.resumoPlanejado) out.push(paragrafo(s.resumoPlanejado, { bold: true, color: COR.navy }));

  out.push(h2("Planejado na semana e situação atual"));
  if (s.semReferencia) {
    out.push(nota("O planejamento foi enviado antes de a plataforma guardar o planejado para comparação; não há o confronto item a item. Abaixo, as metas registradas em cada dia."));
  } else if (!s.planejado) {
    out.push(nota("O planejamento desta semana não foi enviado. Abaixo, as metas registradas em cada dia."));
  } else if (!s.planejado.length) {
    out.push(nota("Nenhuma meta do planejamento entrou na conta: o envio não tinha metas de hoje em diante, ou as que tinha saíram depois por terem sido lançadas por engano."));
  } else {
    out.push(
      tabela(
        ["Planejada para", "Meta", "Situação", "Horas", "Detalhe"],
        s.planejado.map((l) => [
          { text: l.dia },
          textoMeta(l.descricao, l.tarefa ? [`Tarefa: ${l.tarefa}`] : []),
          selo(l.selo),
          { text: l.horas, color: l.horas === "—" ? COR.cinza : COR.texto },
          l.detalhe ? { text: l.detalhe, fontSize: 7.5 } : vazio(),
        ]),
        [11, 32, 17, 9, 31],
      ),
    );
  }

  if (s.naoPlanejadas.length) {
    out.push(h2("Metas não planejadas"));
    out.push(paragrafo("Incluídas depois do envio do planejamento.", { fontSize: 8, color: COR.cinza }));
    out.push(
      tabela(
        ["Dia", "Meta", "Situação", "Horas"],
        s.naoPlanejadas.map((l) => [
          { text: l.dia },
          textoMeta(l.descricao, l.tarefa ? [`Tarefa: ${l.tarefa}`] : []),
          selo(l.selo),
          { text: l.horas, color: l.horas === "—" ? COR.cinza : COR.texto },
        ]),
        [12, 60, 17, 11],
      ),
    );
  }

  out.push(h2("Dia a dia"));
  if (!s.dias.length) out.push(nota("Nenhum registro nesta semana."));
  for (const d of s.dias) out.push(...dia(d));

  if (s.alteracoes.length) {
    out.push(h2("Alterações no planejamento"));
    out.push(paragrafo("Mudanças de dia e cancelamentos feitos depois que o planejado ficou fixo, da mais recente para a mais antiga.", { fontSize: 8, color: COR.cinza }));
    out.push(
      tabela(
        ["Registrada em", "Meta", "Alteração", "Motivo", "Antecedência"],
        s.alteracoes.map((a) => [
          { text: a.quando },
          textoMeta(a.descricao, []),
          { text: a.mudanca },
          a.motivo ? { text: a.motivo } : vazio(),
          a.antecedencia ? selo(a.antecedencia) : vazio(),
        ]),
        [14, 34, 18, 18, 16],
      ),
    );
  }
  return out;
}

// ------------------------------------------------------------------ documento

/**
 * A Roboto embutida não tem setas, marcas de "feito" nem emoji: no PDF, eles
 * sairiam em branco. O texto digitado ("Visita ✓ → próxima etapa") passa a
 * equivalentes que a fonte tem.
 */
export function limparTexto(t: string): string {
  return t
    .replace(/[→⇒➜➔➝⟶]/g, "->")
    .replace(/[←⇐⟵]/g, "<-")
    .replace(/[↑↓⇑⇓]/g, "")
    .replace(/[✓✔☑✅]/g, "(ok)")
    .replace(/[✗✘❌❎]/g, "(x)")
    .replace(/[⚠❗❕]/g, "(!)")
    .replace(/\p{Extended_Pictographic}/gu, "")
    .replace(/[\uFE0E\uFE0F\u200D]/g, "")
    .replace(/[ \t]{2,}/g, " ");
}

/** O relatório com todos os textos passados por `limparTexto`. */
function limparTextos<T>(v: T): T {
  if (typeof v === "string") return limparTexto(v) as T;
  if (Array.isArray(v)) return v.map((x) => limparTextos(x)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, limparTextos(x)])) as T;
  return v;
}

export function definicaoRelatorioPdf(relatorio: RelatorioSemana, logo: string): No {
  const r = limparTextos(relatorio);
  const equipe = !!r.equipe;
  const content: No[] = [
    { text: "EXPEDIENTE", fontSize: 8, bold: true, color: COR.laranja, characterSpacing: 1.2 },
    { text: r.titulo, fontSize: 20, bold: true, color: COR.navy, margin: [0, 2, 0, 2] },
    { text: `${r.escopo} · situação em ${r.situacaoEm}`, fontSize: 10, color: COR.cinza, margin: [0, 0, 0, 8] },
    paragrafo(
      "O que foi planejado na semana e o que foi realizado até o momento desta geração. Metas de dias que ainda não chegaram aparecem como previstas; " +
        "as horas incluem os lançamentos em andamento até este instante.",
      { fontSize: 8.5, color: COR.cinza, margin: [0, 0, 0, 10] },
    ),
  ];
  if (equipe) content.push(...resumoEquipe(r));
  if (!r.pessoas.length) content.push(nota("Ninguém registrou metas nas últimas semanas."));
  r.pessoas.forEach((s, i) => content.push(...secaoPessoa(s, equipe, equipe || i > 0)));

  return {
    pageSize: "A4",
    pageOrientation: "portrait",
    pageMargins: [MARGEM.l, MARGEM.t, MARGEM.r, MARGEM.b],
    info: { title: r.arquivo, author: "GTA Energia", creator: "Plataforma GTA", subject: `Expediente · ${r.titulo} · ${r.escopo}` },
    header: () => ({
      margin: [MARGEM.l, 22, MARGEM.r, 0],
      stack: [
        {
          columns: [
            logo ? { image: logo, fit: [120, 30], width: 130 } : { text: "GTA ENERGIA", bold: true, fontSize: 9, color: COR.navy, width: 130, margin: [0, 8, 0, 0] },
            { text: `Expediente · ${r.titulo} · ${r.escopo}`, alignment: "right", fontSize: 7.5, color: COR.cinza, margin: [0, 8, 0, 0] },
          ],
        },
        { canvas: [{ type: "line", x1: 0, y1: 6, x2: LARGURA, y2: 6, lineWidth: 1, lineColor: COR.laranja }] },
      ],
    }),
    footer: (pagina: number, total: number) => ({
      margin: [MARGEM.l, 14, MARGEM.r, 0],
      stack: [
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: LARGURA, y2: 0, lineWidth: 0.5, lineColor: COR.borda }] },
        {
          columns: [
            { text: `Situação em ${r.situacaoEm} · Plataforma GTA` },
            { text: `Página ${pagina} de ${total}`, alignment: "right" },
          ],
          fontSize: 7.5,
          color: COR.cinza,
          margin: [0, 5, 0, 0],
        },
      ],
    }),
    // Título que começaria no pé da página desce para a seguinte, com o que vem
    // depois dele. (A lista de nós seguintes inclui o cabeçalho e o rodapé da
    // página, então "nenhum nó depois" nunca acontece: vale a posição.)
    pageBreakBefore: (no: { headlineLevel?: number; startPosition?: { verticalRatio?: number } }) =>
      no.headlineLevel === 1 && (no.startPosition?.verticalRatio ?? 0) > 0.84,
    content,
    defaultStyle: { font: "Roboto", fontSize: 8.5, color: COR.texto },
  };
}

export async function gerarRelatorioPdf(r: RelatorioSemana, logo: string): Promise<Blob> {
  const pdfMake = (await import("pdfmake/build/pdfmake")).default;
  const fontes = (await import("pdfmake/build/vfs_fonts")).default;
  const vfs = fontes.pdfMake?.vfs ?? fontes;
  if (pdfMake.addVirtualFileSystem) pdfMake.addVirtualFileSystem(vfs);
  else pdfMake.vfs = vfs;
  const def = definicaoRelatorioPdf(r, logo);
  return new Promise<Blob>((resolve) => pdfMake.createPdf(def).getBlob((b) => resolve(b)));
}
