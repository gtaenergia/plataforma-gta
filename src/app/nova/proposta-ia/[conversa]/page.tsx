import { notFound } from "next/navigation";
import { AppHeader } from "@/components/AppHeader";
import { Conversa } from "@/components/proposta-ia/conversa/Conversa";
import { getOrcamentoStore } from "@/lib/orcamentos/store";
import { pareceId } from "@/lib/documentos/envio";
import { requirePageUser } from "@/lib/session";
import { getConversasStore } from "@/lib/proposta-ia/conversa/store";
import { conversaParaATela } from "@/lib/proposta-ia/conversa/turno";
import { faltando, temRevisaoPendente } from "@/lib/proposta-ia/conversa/regras";
import { podeExcluirConversa } from "@/lib/proposta-ia/conversa/exclusao";
import { MAX_BYTES_ANEXO, MAX_BYTES_ENVIO_DIRETO_PELA_ROTA } from "@/lib/proposta-ia/conversa/tipos";

/**
 * Uma conversa de proposta. Aberta a toda a equipe: o título é a referência
 * da proposta, e o histórico mostra quem escreveu cada mensagem.
 */
export default async function ConversaDaPropostaPage({ params }: { params: Promise<{ conversa: string }> }) {
  const user = await requirePageUser();
  const { conversa: id } = await params;
  const c = pareceId(id) ? await getConversasStore().get(id) : null;
  if (!c) notFound();
  const resto = await conversaParaATela(c);
  const orc = c.estado.envio ? await getOrcamentoStore().get(c.estado.envio.orcamentoId) : null;
  const direto = Boolean(process.env.BLOB_READ_WRITE_TOKEN);

  return (
    <div className="min-h-screen">
      <AppHeader userName={user.name} avatarUrl={user.avatarUrl} isAdmin={user.role === "admin"} />
      <main className="py-4">
        <Conversa
          me={{ email: user.email, nome: user.name || user.email }}
          envio={{ direto, limiteDaRota: direto ? MAX_BYTES_ENVIO_DIRETO_PELA_ROTA : MAX_BYTES_ANEXO, maximo: MAX_BYTES_ANEXO }}
          inicial={{
            conversa: {
              id: c.id,
              titulo: c.titulo,
              ...(c.propostaId ? { propostaId: c.propostaId } : {}),
              estado: c.estado,
              falta: faltando(c.estado.dados),
              revisaoPendente: temRevisaoPendente(c.estado),
              aprovacao: orc ? { id: orc.id, estacao: orc.estacao, referencia: orc.referencia } : null,
              ocupada: c.ocupadaAte && new Date(c.ocupadaAte).getTime() > Date.now() ? { por: c.ocupadaPor } : null,
              podeExcluir: podeExcluirConversa(c, user),
            },
            ...resto,
          }}
        />
      </main>
    </div>
  );
}
