/**
 * Texto que veio de dentro de um arquivo (nome de item de ZIP, de aba) e vai
 * para o modelo numa linha da plataforma. O nome é escolhido por quem montou o
 * arquivo: com uma quebra de linha, ele passaria por linha nossa ("fim do
 * arquivo", "instrução"). Aqui ele vira uma linha só, sem caractere invisível
 * nem de controle, e sem tamanho para carregar um texto dentro.
 */

/** Um nome de arquivo ou de aba comum cabe inteiro. */
const MAX_NOME = 80;
/** O fim do nome fica quando ele é cortado: é onde está a extensão. */
const FIM_DO_NOME = 20;

/** Uma linha só, sem caractere de controle nem invisível; acima de `max`, corta o fim. */
export function emUmaLinha(texto: string, max: number): string {
  const limpo = semControles(texto);
  const letras = [...limpo];
  return letras.length <= max ? limpo : `${letras.slice(0, max - 1).join("")}…`;
}

/** O nome para mostrar ao modelo: até 80 caracteres, com o começo e a extensão. */
export function nomeLimpo(nome: string): string {
  const limpo = semControles(nome);
  const letras = [...limpo];
  if (letras.length <= MAX_NOME) return limpo || "(sem nome)";
  return `${letras.slice(0, MAX_NOME - FIM_DO_NOME - 1).join("")}…${letras.slice(-FIM_DO_NOME).join("")}`;
}

/** Cf: marcas invisíveis e de direção do texto. Cs: metade solta de um caractere. Cc, Zl e Zp: controles e quebras de linha. */
const semControles = (s: string) => s.replace(/[\p{Cf}\p{Cs}]/gu, "").replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ").trim();
