/**
 * Os itens do menu do usuário (canto superior direito), fora a troca de
 * ferramenta, o tema e Sair. O cabeçalho desenha os links a partir daqui.
 *
 * O mapa da plataforma nas instruções da assistente (`lib/assistente/prompt.ts`)
 * cita cada um destes itens, e o teste `assistente-mapa.test.ts` confere: um
 * item novo que o mapa não cite faz o teste falhar antes de chegar à produção.
 */

export interface LinkDoMenu {
  href: string;
  label: string;
  /** Só aparece para administradores. */
  soAdmin?: boolean;
}

export const LINKS_DO_MENU_DO_USUARIO: LinkDoMenu[] = [
  { href: "/conta", label: "Minha conta" },
  { href: "/calendario", label: "Calendário" },
  // Consulta de todo dia, mas não uma etapa do trabalho: fica aqui, com o
  // Calendário, e não na barra de Operações (decisão do dono). Vale em
  // qualquer ferramenta — o contato do fornecedor serve a quem orça e a quem paga.
  { href: "/fornecedores", label: "Fornecedores" },
  // Modelos e documentos internos da GTA, por categoria.
  { href: "/documentos", label: "Documentos" },
  // Usuários, cargos, planejamento, armazenamento e a base de conhecimento da
  // assistente ficam juntos no painel (pedido do dono, 15/12/2026).
  { href: "/admin", label: "Painel do administrador", soAdmin: true },
];

/** O item que coloca a plataforma na tela inicial do celular (ver `components/pwa/InstalarAplicativo.tsx`). */
export const ROTULO_INSTALAR_APLICATIVO = "Instalar aplicativo";
