import { BookOpen, CalendarClock, HardDrive, ShieldCheck, Users, type LucideIcon } from "lucide-react";

/**
 * As áreas do Painel do administrador (`/admin`). Antes eram itens soltos no
 * menu do perfil; o dono pediu para agrupar (15/12/2026).
 *
 * O mapa da plataforma nas instruções da assistente cita cada área pelo
 * título, e o teste `assistente-mapa.test.ts` confere.
 */
export const AREAS_DO_PAINEL: { href: string; titulo: string; descricao: string; Icone: LucideIcon }[] = [
  {
    href: "/admin/usuarios",
    titulo: "Gerenciar usuários",
    descricao: "Cadastre quem acessa a plataforma, defina o cargo e o acesso ao Financeiro, desative ou exclua contas.",
    Icone: Users,
  },
  {
    href: "/admin/cargos",
    titulo: "Cargos e permissões",
    descricao: "Crie cargos e defina o que cada um pode fazer na plataforma.",
    Icone: ShieldCheck,
  },
  {
    href: "/admin/planejamento",
    titulo: "Planejamento e capacidade",
    descricao: "Jornada de cada profissional, catálogo de demandas com a duração média e feriados, para indicar responsáveis e calcular prazos.",
    Icone: CalendarClock,
  },
  {
    href: "/admin/armazenamento",
    titulo: "Armazenamento",
    descricao: "Quanto o banco e os arquivos estão ocupando, e o que está ocupando.",
    Icone: HardDrive,
  },
  {
    href: "/admin/conhecimento",
    titulo: "Conhecimento da assistente",
    descricao: "Arquivos em Markdown com procedimentos e informações da GTA, que a assistente consulta para responder.",
    Icone: BookOpen,
  },
];
