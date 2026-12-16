import { redirect } from "next/navigation";

/**
 * O painel Ajuda saiu em 15/12/2026: o dono o achou redundante. Os manuais em
 * PDF passaram para Documentos (categoria "Manuais da plataforma", ver
 * `lib/documentos/manuais-da-ajuda.ts`), e os guias "Como precificar"
 * continuam em `/ajuda/<serviço>`, abertos pelo botão de cada configurador.
 * Quem chega pelo endereço antigo (um aviso, um favorito) vai para Documentos.
 */
export default function AjudaPage() {
  redirect("/documentos");
}
