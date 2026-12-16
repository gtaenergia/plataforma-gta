import { describe, expect, it } from "vitest";
import { AREAS_DO_PAINEL } from "@/lib/admin/areas";
import { INSTRUCOES } from "@/lib/assistente/prompt";
import { LINKS_DO_MENU_DO_USUARIO, ROTULO_INSTALAR_APLICATIVO } from "@/lib/produtos/menu-do-usuario";
import { PRODUTOS, type ProdutoKey } from "@/lib/produtos/registry";

/**
 * Trava do mapa da assistente. As instruções dela (`lib/assistente/prompt.ts`)
 * descrevem as telas da plataforma; o mapa é atualizado no mesmo commit de cada
 * mudança, e este teste garante que nenhum item de menu fique de fora: um item
 * novo ou renomeado em Operações, no CRM, no menu do usuário ou no Painel do
 * administrador que o mapa não cite faz o teste (e o CI) falhar antes de a
 * mudança chegar à produção.
 *
 * O teste pega item de menu; mudança de comportamento DENTRO de uma tela não
 * tem como ser conferida aqui — para isso vale a regra de atualizar o mapa em
 * toda entrega que mexe em tela.
 */

const ARQUIVO = "src/lib/assistente/prompt.ts";

/** As seções do mapa, na ordem em que aparecem. */
const SECAO: Record<"operacoes" | "crm" | "usuario" | "painel", string> = {
  operacoes: "Operações (menu superior):",
  crm: "CRM (menu superior):",
  usuario: "Menu do usuário:",
  painel: "Painel do administrador (só administradores):",
};
const FIM_DO_MAPA = "Se a pessoa perguntar como fazer algo";

/** O texto de uma seção: do marcador até o próximo marcador (ou o fim do mapa). */
function secao(marcador: string): string {
  const inicio = INSTRUCOES.indexOf(marcador);
  if (inicio < 0) throw new Error(`O mapa da assistente perdeu a seção "${marcador}" (${ARQUIVO}).`);
  const depois = inicio + marcador.length;
  const fins = [...Object.values(SECAO), FIM_DO_MAPA].map((m) => INSTRUCOES.indexOf(m, depois)).filter((i) => i > 0);
  return INSTRUCOES.slice(inicio, Math.min(...fins, INSTRUCOES.length));
}

/** Os rótulos que o texto não cita (com a caixa como está na tela). */
const naoCitados = (texto: string, rotulos: string[]) => rotulos.filter((r) => !texto.includes(r));

/**
 * O Financeiro fica fora do alcance da assistente (decisão de 14/12/2026): o
 * mapa só diz que ele existe e para quem. Uma ferramenta nova precisa entrar
 * aqui, com seção própria no mapa, ou na lista de fora — de propósito.
 */
const SECAO_DO_PRODUTO: Record<ProdutoKey, string | "fora do mapa"> = {
  operacoes: SECAO.operacoes,
  crm: SECAO.crm,
  financeiro: "fora do mapa",
};

describe("mapa da plataforma nas instruções da assistente", () => {
  it("cada item do menu de Operações e do CRM aparece na seção da ferramenta", () => {
    for (const produto of PRODUTOS) {
      const marcador = SECAO_DO_PRODUTO[produto.key];
      expect(marcador, `A ferramenta ${produto.label} é nova: dê a ela uma seção no mapa (${ARQUIVO}) e registre-a neste teste.`).toBeDefined();
      if (marcador === "fora do mapa") continue;
      const rotulos = [...produto.nav.map((i) => i.label), ...(produto.config ? [produto.config.label] : [])];
      expect(naoCitados(secao(marcador), rotulos), `Itens do menu de ${produto.label} que o mapa da assistente não cita: atualize "${marcador}" em ${ARQUIVO}.`).toEqual([]);
    }
  });

  it("toda ferramenta é citada pelo nome, inclusive a que fica fora do alcance da assistente", () => {
    expect(naoCitados(INSTRUCOES, PRODUTOS.map((p) => p.label))).toEqual([]);
  });

  it("cada item do menu do usuário aparece na seção do menu do usuário", () => {
    const rotulos = [...LINKS_DO_MENU_DO_USUARIO.map((l) => l.label), ROTULO_INSTALAR_APLICATIVO];
    expect(naoCitados(secao(SECAO.usuario), rotulos), `Itens do menu do usuário que o mapa da assistente não cita: atualize "${SECAO.usuario}" em ${ARQUIVO}.`).toEqual([]);
  });

  it("cada área do Painel do administrador aparece na seção do painel", () => {
    expect(
      naoCitados(secao(SECAO.painel), AREAS_DO_PAINEL.map((a) => a.titulo)),
      `Áreas do Painel do administrador que o mapa da assistente não cita: atualize "${SECAO.painel}" em ${ARQUIVO}.`,
    ).toEqual([]);
  });

  it("as seções estão na ordem esperada (a seção de uma não engole a da outra)", () => {
    const posicoes = Object.values(SECAO).map((m) => INSTRUCOES.indexOf(m));
    expect(posicoes.every((p) => p >= 0)).toBe(true);
    expect([...posicoes].sort((a, b) => a - b)).toEqual(posicoes);
  });

  it("a conferência acusa um item que falta (o teste não passa à toa)", () => {
    expect(naoCitados("CRM (menu superior): Início, Funil", ["Início", "Funil", "Agenda"])).toEqual(["Agenda"]);
  });
});
