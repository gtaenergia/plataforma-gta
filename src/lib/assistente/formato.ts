/**
 * A resposta do assistente, repartida para a tela desenhar: parágrafos, listas,
 * **negrito** e caminhos internos da plataforma, que viram links.
 *
 * O texto vem de um modelo e pode carregar trechos de dados digitados por
 * qualquer pessoa (títulos de tarefa, observações). Por isso a tela NUNCA
 * injeta HTML: desenha estes trechos um a um. E só vira link o caminho interno
 * de uma área conhecida — endereço de fora continua texto, por mais que pareça
 * um link.
 */

export type Trecho = { tipo: "texto" | "negrito"; texto: string } | { tipo: "link"; texto: string; href: string };
export type Bloco = { tipo: "paragrafo"; linhas: Trecho[][] } | { tipo: "lista"; ordenada: boolean; itens: Trecho[][] };

/** As áreas da plataforma para onde o assistente pode apontar. */
const AREAS = [
  "tarefas", "expediente", "propostas", "aprovacoes", "engenharia", "precos", "fornecedores", "ajuda", "calendario", "conta", "crm", "financeiro", "admin",
];

/** `/tarefas/abc-123`, `/expediente?dia=2026-12-14`… sem a pontuação que encerra a frase. */
const CAMINHO = new RegExp(`(?<![\\w/.:])/(?:${AREAS.join("|")})(?:[/?#][\\w\\-./?=&%#@+]*)?(?![\\w-])`, "g");

/** O endereço termina num identificador de registro (uuid)? */
const COM_ID = /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:[?#].*)?$/i;

/**
 * O texto do link. O endereço de uma tela ("/tarefas", "/expediente?dia=…") é
 * legível e fica como está; o de um registro termina num identificador que
 * ninguém lê, e vira "Abrir a tarefa".
 */
export function rotuloDoLink(href: string): string {
  if (!COM_ID.test(href)) return href;
  if (href.startsWith("/tarefas/")) return "Abrir a tarefa";
  if (href.startsWith("/crm/negociacoes/")) return "Abrir a negociação";
  if (href.startsWith("/crm/clientes/")) return "Abrir o cliente";
  return "Abrir";
}

function comLinks(texto: string, negrito: boolean): Trecho[] {
  const tipo = negrito ? "negrito" : "texto";
  const trechos: Trecho[] = [];
  let de = 0;
  for (const m of texto.matchAll(CAMINHO)) {
    // O ponto ou a vírgula que fecha a frase não faz parte do endereço.
    const href = m[0].replace(/[.,;:!?)]+$/, "");
    const inicio = m.index;
    if (inicio > de) trechos.push({ tipo, texto: texto.slice(de, inicio) });
    trechos.push({ tipo: "link", texto: rotuloDoLink(href), href });
    de = inicio + href.length;
  }
  if (de < texto.length) trechos.push({ tipo, texto: texto.slice(de) });
  return trechos;
}

/** Uma linha em trechos: `**negrito**` e os caminhos internos. */
export function trechosDaLinha(linha: string): Trecho[] {
  const trechos: Trecho[] = [];
  // Só o par fechado vira negrito: um `**` solto (texto ainda chegando) fica como está.
  const partes = linha.split(/(\*\*[^*\n]+\*\*)/g);
  for (const parte of partes) {
    if (!parte) continue;
    const negrito = parte.length > 4 && parte.startsWith("**") && parte.endsWith("**");
    trechos.push(...comLinks(negrito ? parte.slice(2, -2) : parte, negrito));
  }
  return trechos;
}

const ITEM = /^\s*(?:[-*•]|(\d{1,2})[.)])\s+(.*)$/;

/** O texto inteiro em blocos: linhas em branco separam parágrafos; linhas com marcador formam listas. */
export function segmentar(texto: string): Bloco[] {
  const blocos: Bloco[] = [];
  let atual: Bloco | null = null;
  for (const bruta of texto.replace(/\r\n?/g, "\n").split("\n")) {
    const linha = bruta.trimEnd();
    if (!linha.trim()) {
      atual = null;
      continue;
    }
    const item = ITEM.exec(linha);
    if (item) {
      // Passo a passo numerado continua numerado: a ordem é parte da instrução.
      const ordenada = item[1] !== undefined;
      if (atual?.tipo !== "lista" || atual.ordenada !== ordenada) {
        atual = { tipo: "lista", ordenada, itens: [] };
        blocos.push(atual);
      }
      atual.itens.push(trechosDaLinha(item[2]));
      continue;
    }
    // O modelo foi instruído a não usar títulos; se usar, o "#" não aparece.
    const semTitulo = linha.replace(/^\s{0,3}#{1,6}\s+/, "");
    if (atual?.tipo !== "paragrafo") {
      atual = { tipo: "paragrafo", linhas: [] };
      blocos.push(atual);
    }
    atual.linhas.push(trechosDaLinha(semTitulo));
  }
  return blocos;
}
