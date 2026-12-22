/**
 * Diagrama unifilar do carregador veicular (EV) em SVG.
 *
 * Segue o mesmo estilo visual dos diagramas do Quadro de Cargas
 * (`src/lib/engenharia/quadro/diagramas.ts`): SVG puro, cores da GTA.
 */

import type { SizingEV } from "./engine";

export interface DiagramaEVInput {
  /** Nome do cliente (cabeçalho). */
  cliente: string;
  /** Referência da proposta (ex.: "EV-SILVA-001/2026"). */
  referencia: string;
  /** Potência do carregador (texto, ex.: "7,4 kW"). */
  potenciaKw: string;
  /** Dados do dimensionamento. */
  sizing: SizingEV;
  /** Quantidade de pontos de recarga. */
  qtdPontos: number;
  /** Distância em metros. */
  distanciaM: number;
}

const F = "Roboto, Arial, Helvetica, sans-serif";
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const txt = (
  x: number, y: number, s: string,
  o: { size?: number; cor?: string; anchor?: "start" | "middle" | "end"; peso?: number } = {},
) =>
  `<text x="${x}" y="${y}" font-family="${F}" font-size="${o.size ?? 9}" fill="${o.cor ?? "#1F2937"}" text-anchor="${o.anchor ?? "middle"}"${o.peso ? ` font-weight="${o.peso}"` : ""}>${esc(s)}</text>`;

const nf = (v: number, d = 1) =>
  (Number.isFinite(v) ? v : 0).toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d });

const secFmt = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 1 });

function simboloDisjuntor(cx: number, y: number, label: string, sublabel: string): string {
  return [
    `<rect x="${cx - 24}" y="${y}" width="48" height="28" rx="4" fill="#FFFFFF" stroke="#1A2F4A" stroke-width="1.2"/>`,
    `<circle cx="${cx - 7}" cy="${y + 20}" r="2" fill="#1A2F4A"/>`,
    `<line x1="${cx - 7}" y1="${y + 20}" x2="${cx + 8}" y2="${y + 7}" stroke="#1A2F4A" stroke-width="2" stroke-linecap="round"/>`,
    `<line x1="${cx + 6}" y1="${y + 5}" x2="${cx + 6}" y2="${y + 11}" stroke="#1A2F4A" stroke-width="1.5" stroke-linecap="round"/>`,
    `<line x1="${cx - 3}" y1="${y + 10}" x2="${cx + 3}" y2="${y + 16}" stroke="#1A2F4A" stroke-width="1.3"/>`,
    `<line x1="${cx + 3}" y1="${y + 10}" x2="${cx - 3}" y2="${y + 16}" stroke="#1A2F4A" stroke-width="1.3"/>`,
    txt(cx + 30, y + 12, label, { size: 9, anchor: "start", peso: 600 }),
    txt(cx + 30, y + 24, sublabel, { size: 7.5, anchor: "start", cor: "#64748B" }),
  ].join("");
}

function simboloDR(cx: number, y: number, label: string, sublabel: string): string {
  return [
    `<rect x="${cx - 24}" y="${y}" width="48" height="28" rx="4" fill="#FFFFFF" stroke="#1A2F4A" stroke-width="1.2"/>`,
    `<circle cx="${cx - 7}" cy="${y + 20}" r="2" fill="#1A2F4A"/>`,
    `<line x1="${cx - 7}" y1="${y + 20}" x2="${cx + 8}" y2="${y + 7}" stroke="#1A2F4A" stroke-width="2" stroke-linecap="round"/>`,
    `<line x1="${cx + 6}" y1="${y + 5}" x2="${cx + 6}" y2="${y + 11}" stroke="#1A2F4A" stroke-width="1.5" stroke-linecap="round"/>`,
    `<line x1="${cx - 3}" y1="${y + 10}" x2="${cx + 3}" y2="${y + 16}" stroke="#1A2F4A" stroke-width="1.3"/>`,
    `<line x1="${cx + 3}" y1="${y + 10}" x2="${cx - 3}" y2="${y + 16}" stroke="#1A2F4A" stroke-width="1.3"/>`,
    `<circle cx="${cx + 16}" cy="${y + 14}" r="6" fill="none" stroke="#5B4FCF" stroke-width="1.4"/>`,
    txt(cx + 30, y + 12, label, { size: 9, anchor: "start", peso: 600 }),
    txt(cx + 30, y + 24, sublabel, { size: 7.5, anchor: "start", cor: "#64748B" }),
  ].join("");
}

function simboloDPS(cx: number, y: number, label: string): string {
  return [
    `<rect x="${cx - 20}" y="${y}" width="40" height="24" rx="4" fill="#FFFFFF" stroke="#1A2F4A" stroke-width="1.2"/>`,
    `<path d="M${cx - 4} ${y + 4} L${cx + 3} ${y + 10} L${cx - 3} ${y + 13} L${cx + 4} ${y + 19}" fill="none" stroke="#F26522" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`,
    txt(cx + 26, y + 15, label, { size: 8, anchor: "start", cor: "#475569" }),
  ].join("");
}

function simboloAterramento(cx: number, y: number): string {
  return [
    `<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 10}" stroke="#1A2F4A" stroke-width="1.8"/>`,
    `<line x1="${cx - 14}" y1="${y + 10}" x2="${cx + 14}" y2="${y + 10}" stroke="#1A2F4A" stroke-width="2.2"/>`,
    `<line x1="${cx - 9}" y1="${y + 16}" x2="${cx + 9}" y2="${y + 16}" stroke="#1A2F4A" stroke-width="1.8"/>`,
    `<line x1="${cx - 5}" y1="${y + 22}" x2="${cx + 5}" y2="${y + 22}" stroke="#1A2F4A" stroke-width="1.4"/>`,
  ].join("");
}

function caixaCarga(cx: number, y: number, linhas: string[]): string {
  const w = 190;
  const h = 16 + linhas.length * 14;
  return [
    `<rect x="${cx - w / 2}" y="${y}" width="${w}" height="${h}" rx="6" fill="#FFFFFF" stroke="#1A2F4A" stroke-width="1.4"/>`,
    ...linhas.map((l, i) =>
      txt(cx, y + 14 + i * 14, l, { size: i === 0 ? 9 : 8, peso: i === 0 ? 700 : 400, cor: i === 0 ? "#1A2F4A" : "#475569" }),
    ),
  ].join("");
}

export function svgUnifilarEV(d: DiagramaEVInput): { svg: string; largura: number; altura: number } {
  const s = d.sizing;
  const mono = s.tensao <= 220;
  const pontos = Math.max(1, d.qtdPontos);
  const partes: string[] = [];

  const COL = 200;
  const largura = Math.max(640, pontos * COL + 340);
  const cx0 = largura / 2;

  // Cabeçalho
  partes.push(`<rect x="0" y="0" width="${largura}" height="60" fill="#1A2F4A"/>`);
  partes.push(txt(30, 24, "DIAGRAMA UNIFILAR — CARREGADOR VEICULAR (EV)", { size: 13, cor: "#FFFFFF", peso: 700, anchor: "start" }));
  partes.push(txt(30, 44, `${d.cliente} — ${d.referencia}`, { size: 10, cor: "#C9D3E6", anchor: "start" }));
  partes.push(txt(largura - 30, 24, `${d.potenciaKw.replace(".", ",")} kW · ${mono ? "Monofásico 220 V" : "Trifásico 380 V"}`, { size: 10, cor: "#FFFFFF", peso: 600, anchor: "end" }));
  partes.push(txt(largura - 30, 44, `${pontos} ponto${pontos > 1 ? "s" : ""} · ${nf(d.distanciaM, 0)} m`, { size: 9, cor: "#C9D3E6", anchor: "end" }));

  // Origem (rede / QD geral)
  const yOrigem = 90;
  partes.push(`<rect x="${cx0 - 100}" y="${yOrigem}" width="200" height="40" rx="6" fill="#1A2F4A"/>`);
  partes.push(txt(cx0, yOrigem + 17, "REDE / QUADRO GERAL", { size: 10, cor: "#FFFFFF", peso: 700 }));
  partes.push(txt(cx0, yOrigem + 33, `${mono ? "Fase + Neutro" : "3 Fases + Neutro"} · ${s.tensao} V`, { size: 8.5, cor: "#C9D3E6" }));

  // Linha vertical da origem ao barramento
  const yBarramento = 150;
  partes.push(`<line x1="${cx0}" y1="${yOrigem + 40}" x2="${cx0}" y2="${yBarramento}" stroke="#1A2F4A" stroke-width="2"/>`);

  // Barramento de alimentação
  const barLargura = Math.max(300, pontos * COL + 60);
  const barX0 = cx0 - barLargura / 2;
  const barX1 = cx0 + barLargura / 2;
  partes.push(`<line x1="${barX0}" y1="${yBarramento}" x2="${barX1}" y2="${yBarramento}" stroke="#F26522" stroke-width="4"/>`);
  partes.push(txt(barX1 + 10, yBarramento + 4, "Barramento", { size: 8, anchor: "start", cor: "#F26522", peso: 600 }));

  // Circuitos terminais (1 por ponto de recarga)
  const centros: number[] = [];
  for (let i = 0; i < pontos; i++) {
    centros.push(pontos === 1 ? cx0 : barX0 + 40 + ((barX1 - barX0 - 80) * i) / Math.max(1, pontos - 1));
  }

  let maxY = yBarramento;

  for (let i = 0; i < pontos; i++) {
    const cx = centros[i];
    const tagPonto = pontos > 1 ? ` (Ponto ${i + 1})` : "";

    // Linha do barramento ao quadro de proteção
    let y = yBarramento;
    partes.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 30}" stroke="#1A2F4A" stroke-width="1.6"/>`);
    y += 30;

    // Quadro de proteção IP65
    const qTop = y - 10;
    const qH = 28 + 16 + 50 + 28 + 20;
    partes.push(`<rect x="${cx - 50}" y="${qTop}" width="180" height="${qH}" rx="4" fill="none" stroke="#5B4FCF" stroke-width="1" stroke-dasharray="6 3"/>`);
    partes.push(txt(cx - 44, qTop - 3, `Quadro IP65${tagPonto}`, { size: 7.5, anchor: "start", cor: "#5B4FCF", peso: 600 }));

    // Disjuntor
    partes.push(simboloDisjuntor(cx, y, `${s.disjuntorA} A · ${s.polos}P`, "Curva C"));
    y += 28;
    partes.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 16}" stroke="#1A2F4A" stroke-width="1.6"/>`);
    y += 16;

    // DPS (ramificação lateral, antes do DR)
    const dpsX = cx + 55;
    partes.push(`<line x1="${cx}" y1="${y}" x2="${dpsX - 20}" y2="${y}" stroke="#1A2F4A" stroke-width="1.2"/>`);
    partes.push(simboloDPS(dpsX, y - 12, `${s.nDps}× Cl. II`));
    partes.push(txt(dpsX + 26, y - 8, "275 V / 40 kA", { size: 7, anchor: "start", cor: "#64748B" }));
    partes.push(simboloAterramento(dpsX, y + 12));
    partes.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 50}" stroke="#1A2F4A" stroke-width="1.6"/>`);
    y += 50;

    // DR (após o DPS)
    const drLabel = `DR Tipo ${s.drTipo} · ${s.disjuntorA} A`;
    const drSub = `30 mA · ${s.polos}P`;
    partes.push(simboloDR(cx, y, drLabel, drSub));
    y += 28;
    partes.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 20}" stroke="#1A2F4A" stroke-width="1.6"/>`);
    y += 20;

    // Condutor (trecho vertical com indicações)
    partes.push(`<line x1="${cx}" y1="${y}" x2="${cx}" y2="${y + 100}" stroke="#1A2F4A" stroke-width="1.6"/>`);
    const condDesc = mono ? "F+N+PE" : "3F+N+PE";
    const condutorLabel = `${condDesc} ${secFmt(s.secaoMm2)} mm² HEPR`;
    const eletrodutoLabel = `Eletroduto galv. ${s.eletroduto}`;
    partes.push(txt(cx - 10, y + 20, condutorLabel, { size: 8.5, anchor: "end", peso: 600 }));
    partes.push(txt(cx - 10, y + 34, eletrodutoLabel, { size: 8, anchor: "end", cor: "#475569" }));
    partes.push(txt(cx - 10, y + 48, `${nf(d.distanciaM, 0)} m · In ${nf(s.correnteNominal, 1)} A`, { size: 8, anchor: "end", cor: "#475569" }));
    partes.push(txt(cx - 10, y + 62, `ΔV ${nf(s.quedaPct * 100, 2)}%`, { size: 8, anchor: "end", cor: s.quedaAcimaDoLimite ? "#C62828" : "#475569" }));
    y += 100;

    // Carga (ponto de recarga)
    partes.push(caixaCarga(cx, y, [
      `Ponto de recarga EV${tagPonto}`,
      `${d.potenciaKw.replace(".", ",")} kW · ${mono ? "Monofásico" : "Trifásico"}`,
      `Ib ${nf(s.correnteProjeto, 1)} A (In × 1,25)`,
      `Circuito exclusivo`,
    ]));

    // Aterramento dedicado (abaixo da carga)
    const cargaH = 16 + 4 * 14;
    const aterrY = y + cargaH + 10;
    partes.push(`<line x1="${cx}" y1="${y + cargaH}" x2="${cx}" y2="${aterrY}" stroke="#1A2F4A" stroke-width="1.2" stroke-dasharray="4 3"/>`);
    partes.push(simboloAterramento(cx, aterrY));
    partes.push(txt(cx, aterrY + 30, "Aterramento dedicado", { size: 7.5, cor: "#475569" }));
    partes.push(txt(cx, aterrY + 42, 'Haste 5/8" × 2,40 m', { size: 7.5, cor: "#475569" }));

    maxY = Math.max(maxY, aterrY + 54);
  }

  // Simbologia (legenda)
  const yLeg = maxY + 20;
  partes.push(`<line x1="20" y1="${yLeg}" x2="${largura - 20}" y2="${yLeg}" stroke="#E2E8F0" stroke-width="0.8"/>`);
  partes.push(txt(30, yLeg + 14, "SIMBOLOGIA", { size: 8, anchor: "start", cor: "#1A2F4A", peso: 700 }));

  const legItems: { x: number; label: string; draw: string }[] = [];
  const legY = yLeg + 28;
  const legSpacing = Math.min(150, (largura - 60) / 4);

  // Disjuntor
  const lx1 = 40;
  legItems.push({
    x: lx1, label: "Disjuntor",
    draw: [
      `<rect x="${lx1 - 12}" y="${legY}" width="24" height="14" rx="2" fill="#FFF" stroke="#1A2F4A" stroke-width="1"/>`,
      `<circle cx="${lx1 - 4}" cy="${legY + 10}" r="1.3" fill="#1A2F4A"/>`,
      `<line x1="${lx1 - 4}" y1="${legY + 10}" x2="${lx1 + 5}" y2="${legY + 4}" stroke="#1A2F4A" stroke-width="1.4" stroke-linecap="round"/>`,
      `<line x1="${lx1 + 4}" y1="${legY + 3}" x2="${lx1 + 4}" y2="${legY + 6}" stroke="#1A2F4A" stroke-width="1" stroke-linecap="round"/>`,
      `<line x1="${lx1 - 1}" y1="${legY + 5}" x2="${lx1 + 3}" y2="${legY + 9}" stroke="#1A2F4A" stroke-width="0.9"/>`,
      `<line x1="${lx1 + 3}" y1="${legY + 5}" x2="${lx1 - 1}" y2="${legY + 9}" stroke="#1A2F4A" stroke-width="0.9"/>`,
    ].join(""),
  });

  // DR
  const lx2 = lx1 + legSpacing;
  legItems.push({
    x: lx2, label: "Diferencial (DR)",
    draw: [
      `<rect x="${lx2 - 12}" y="${legY}" width="24" height="14" rx="2" fill="#FFF" stroke="#1A2F4A" stroke-width="1"/>`,
      `<circle cx="${lx2 - 4}" cy="${legY + 10}" r="1.3" fill="#1A2F4A"/>`,
      `<line x1="${lx2 - 4}" y1="${legY + 10}" x2="${lx2 + 5}" y2="${legY + 4}" stroke="#1A2F4A" stroke-width="1.4" stroke-linecap="round"/>`,
      `<line x1="${lx2 + 4}" y1="${legY + 3}" x2="${lx2 + 4}" y2="${legY + 6}" stroke="#1A2F4A" stroke-width="1" stroke-linecap="round"/>`,
      `<line x1="${lx2 - 1}" y1="${legY + 5}" x2="${lx2 + 3}" y2="${legY + 9}" stroke="#1A2F4A" stroke-width="0.9"/>`,
      `<line x1="${lx2 + 3}" y1="${legY + 5}" x2="${lx2 - 1}" y2="${legY + 9}" stroke="#1A2F4A" stroke-width="0.9"/>`,
      `<circle cx="${lx2 + 8}" cy="${legY + 7}" r="3.5" fill="none" stroke="#5B4FCF" stroke-width="1"/>`,
    ].join(""),
  });

  // DPS
  const lx3 = lx1 + legSpacing * 2;
  legItems.push({
    x: lx3, label: "DPS",
    draw: [
      `<rect x="${lx3 - 12}" y="${legY}" width="24" height="14" rx="2" fill="#FFF" stroke="#1A2F4A" stroke-width="1"/>`,
      `<path d="M${lx3 - 3} ${legY + 2} L${lx3 + 2} ${legY + 6} L${lx3 - 2} ${legY + 8} L${lx3 + 3} ${legY + 12}" fill="none" stroke="#F26522" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>`,
    ].join(""),
  });

  // Aterramento
  const lx4 = lx1 + legSpacing * 3;
  legItems.push({
    x: lx4, label: "Aterramento",
    draw: [
      `<line x1="${lx4}" y1="${legY}" x2="${lx4}" y2="${legY + 5}" stroke="#1A2F4A" stroke-width="1.4"/>`,
      `<line x1="${lx4 - 7}" y1="${legY + 5}" x2="${lx4 + 7}" y2="${legY + 5}" stroke="#1A2F4A" stroke-width="1.6"/>`,
      `<line x1="${lx4 - 4}" y1="${legY + 9}" x2="${lx4 + 4}" y2="${legY + 9}" stroke="#1A2F4A" stroke-width="1.2"/>`,
      `<line x1="${lx4 - 2}" y1="${legY + 13}" x2="${lx4 + 2}" y2="${legY + 13}" stroke="#1A2F4A" stroke-width="0.9"/>`,
    ].join(""),
  });

  for (const item of legItems) {
    partes.push(item.draw);
    partes.push(txt(item.x, legY + 24, item.label, { size: 7, cor: "#475569" }));
  }

  // Rodapé
  const yRodape = legY + 38;
  const altura = yRodape + 32;
  partes.push(`<line x1="20" y1="${yRodape}" x2="${largura - 20}" y2="${yRodape}" stroke="#E2E8F0" stroke-width="0.8"/>`);
  partes.push(txt(30, yRodape + 18, "GTA Energia", { size: 9, anchor: "start", cor: "#1A2F4A", peso: 700 }));
  partes.push(txt(largura - 30, yRodape + 18, new Date().toLocaleDateString("pt-BR"), { size: 8, anchor: "end", cor: "#64748B" }));

  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${largura}" height="${altura}" viewBox="0 0 ${largura} ${altura}"><rect width="${largura}" height="${altura}" fill="#FFFFFF"/>${partes.join("")}</svg>`,
    largura,
    altura,
  };
}
