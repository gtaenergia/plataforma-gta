import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { pareceId } from "@/lib/documentos/envio";
import { getTaskStore } from "@/lib/tasks/store";
import { MAX_ANEXOS_POR_TAREFA, TAMANHO_MAXIMO_ANEXO, conferirArquivo, nomeDoArquivo } from "@/lib/tasks/anexos";
import { anexoPublico, apagarArquivo, getAnexosTarefaStore, salvarArquivo, type AnexoGuardado } from "@/lib/tasks/anexos-store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/** Os anexos da tarefa, do mais antigo ao mais novo — sem o endereço dos arquivos. */
export async function GET(_req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  if (!pareceId(id) || !(await getTaskStore().get(id))) return NextResponse.json({ error: "Tarefa não encontrada." }, { status: 404 });
  const anexos = await getAnexosTarefaStore().list(id);
  return NextResponse.json({ anexos: anexos.map(anexoPublico) });
}

/** Envia um arquivo (`multipart/form-data`, campo `arquivo`). Qualquer pessoa da equipe pode anexar. */
export async function POST(req: Request, ctx: Ctx) {
  const me = await getCurrentUser();
  if (!me) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  const { id } = await ctx.params;
  if (!pareceId(id) || !(await getTaskStore().get(id))) return NextResponse.json({ error: "Tarefa não encontrada." }, { status: 404 });

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: "Envio inválido." }, { status: 400 });
  }
  const arquivo = form.get("arquivo");
  if (!(arquivo instanceof File)) return NextResponse.json({ error: "Nenhum arquivo enviado." }, { status: 400 });
  if (arquivo.size === 0) return NextResponse.json({ error: "O arquivo está vazio." }, { status: 422 });
  if (arquivo.size > TAMANHO_MAXIMO_ANEXO) {
    return NextResponse.json({ error: `O arquivo passa do limite de ${TAMANHO_MAXIMO_ANEXO / (1024 * 1024)} MB.` }, { status: 413 });
  }
  const bytes = Buffer.from(await arquivo.arrayBuffer());
  const tipo = conferirArquivo(arquivo.name, bytes);
  if ("erro" in tipo) return NextResponse.json({ error: tipo.erro }, { status: 415 });

  const store = getAnexosTarefaStore();
  if ((await store.list(id)).length >= MAX_ANEXOS_POR_TAREFA) {
    return NextResponse.json(
      { error: `A tarefa já tem ${MAX_ANEXOS_POR_TAREFA} anexos, o máximo. Exclua algum antes de enviar outro.` },
      { status: 409 },
    );
  }

  const anexoId = crypto.randomUUID();
  const nome = nomeDoArquivo(arquivo.name, "Anexo", tipo.extensao);
  let guardado: AnexoGuardado;
  try {
    const onde = await salvarArquivo(id, anexoId, nome, tipo.contentType, bytes);
    guardado = {
      id: anexoId,
      tarefaId: id,
      nome,
      tamanho: bytes.length,
      enviadoPor: me.email,
      enviadoPorNome: me.name || me.email,
      enviadoEm: new Date().toISOString(),
      ...onde,
    };
  } catch (e) {
    console.error("Anexo de tarefa: o arquivo não foi gravado —", e);
    return NextResponse.json({ error: "Não foi possível guardar o arquivo agora. Tente de novo." }, { status: 502 });
  }
  try {
    await store.add(guardado);
  } catch (e) {
    // Sem o registro o arquivo ficaria perdido no armazenamento, ocupando espaço.
    await apagarArquivo(guardado);
    throw e;
  }
  return NextResponse.json({ anexo: anexoPublico(guardado) }, { status: 201 });
}
