import { NextResponse } from "next/server";
import { toFile } from "@anthropic-ai/sdk";
import { ANEXO_MAX_BYTES, ANEXO_VALIDADE_SEGUNDOS, propostaIaHabilitada } from "@/lib/proposta-ia/config";
import { tipoDoArquivo } from "@/lib/proposta-ia/anexos";
import type { AnexoProposta } from "@/lib/proposta-ia/estado";
import { criarCliente, mensagemDoErro, NAO_CONFIGURADO } from "@/lib/proposta-ia/servidor";
import { sanitizarNomeAnexo } from "@/lib/orcamentos/types";
import { getCurrentUser } from "@/lib/session";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Envia um anexo (PDF ou imagem) para a Files API da Anthropic e devolve o id
 * dele. O arquivo não fica guardado na plataforma: cada redação o cita pelo
 * id, e ele expira sozinho no serviço depois de 90 dias.
 */
export async function POST(req: Request) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!propostaIaHabilitada()) return NextResponse.json({ error: NAO_CONFIGURADO }, { status: 503 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido." }, { status: 400 });
  }
  const arquivo = form.get("arquivo");
  if (!(arquivo instanceof File)) return NextResponse.json({ error: "Nenhum arquivo enviado." }, { status: 400 });
  if (arquivo.size === 0) return NextResponse.json({ error: "O arquivo está vazio." }, { status: 422 });
  if (arquivo.size > ANEXO_MAX_BYTES) {
    return NextResponse.json({ error: `O arquivo passa de ${ANEXO_MAX_BYTES / 1024 / 1024} MB. Reduza o tamanho e tente de novo.` }, { status: 413 });
  }

  const nome = sanitizarNomeAnexo(arquivo.name);
  const bytes = new Uint8Array(await arquivo.arrayBuffer());
  const tipo = tipoDoArquivo(arquivo.type, nome, bytes);
  if (!tipo) {
    return NextResponse.json({ error: "Tipo de arquivo não aceito. Anexe PDF ou imagem (JPG, PNG, WEBP ou GIF)." }, { status: 415 });
  }

  try {
    const enviado = await criarCliente().files.upload({
      file: await toFile(bytes, nome, { type: arquivo.type }),
      expires_in_seconds: ANEXO_VALIDADE_SEGUNDOS,
    });
    const anexo: AnexoProposta = {
      fileId: enviado.id,
      nome,
      tipo,
      mediaType: arquivo.type,
      tamanho: arquivo.size,
      enviadoEm: new Date().toISOString(),
    };
    return NextResponse.json({ anexo });
  } catch (e) {
    console.error("Proposta com IA: o anexo não foi enviado —", e);
    const { status, mensagem } = mensagemDoErro(e, me.role === "admin");
    return NextResponse.json({ error: mensagem }, { status });
  }
}
