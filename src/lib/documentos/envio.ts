import { TAMANHO_MAXIMO_DOCUMENTO, conferirArquivo } from "./arquivos";

/**
 * O arquivo de um envio (`multipart/form-data`), conferido: é de um tipo
 * aceito e cabe no limite. `null` = o formulário não trouxe arquivo (na
 * edição, quer dizer "mantenha o atual").
 */
export async function arquivoDoEnvio(
  form: FormData,
): Promise<{ nome: string; bytes: Buffer; extensao: string } | { status: number; error: string } | null> {
  const arquivo = form.get("arquivo");
  if (!(arquivo instanceof File) || arquivo.size === 0) return null;
  if (arquivo.size > TAMANHO_MAXIMO_DOCUMENTO) {
    return { status: 413, error: `O arquivo passa do limite de ${TAMANHO_MAXIMO_DOCUMENTO / (1024 * 1024)} MB.` };
  }
  const bytes = Buffer.from(await arquivo.arrayBuffer());
  const tipo = conferirArquivo(arquivo.name, bytes);
  if ("erro" in tipo) return { status: 415, error: tipo.erro };
  return { nome: arquivo.name, bytes, extensao: tipo.extensao };
}

/** No Postgres o id é `uuid`: um texto qualquer derrubaria a consulta com 500 em vez de 404. */
export const pareceId = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
