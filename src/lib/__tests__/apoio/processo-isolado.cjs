/*
 * O processo separado de `isolado.ts`: carrega um módulo TypeScript do projeto
 * e chama uma função dele, medindo o tempo e o pico de memória. Fica fora do
 * vitest porque um arquivo malicioso derruba (ou trava) o processo inteiro.
 */
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");

const src = path.resolve(__dirname, "../../..");

require.extensions[".ts"] = (modulo, arquivo) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(arquivo, "utf8"), {
    fileName: arquivo,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  modulo._compile(outputText, arquivo);
};
const resolver = Module._resolveFilename;
Module._resolveFilename = function (pedido, ...resto) {
  return resolver.call(this, pedido.startsWith("@/") ? path.join(src, pedido.slice(2)) : pedido, ...resto);
};
// Avisos das bibliotecas sobre o arquivo malformado: não interessam ao teste.
console.warn = () => undefined;

const picoMb = () => process.resourceUsage().maxRSS / 1024;

process.on("message", async ({ modulo, funcao, args, campo }) => {
  try {
    const f = require(path.join(src, modulo))[funcao];
    process.send({ comecou: true });
    const antes = picoMb();
    const inicio = performance.now();
    const valor = await f(...args);
    process.send({ ms: performance.now() - inicio, memoriaMb: picoMb() - antes, valor: campo ? valor[campo] : valor });
  } catch (e) {
    process.send({ erro: e instanceof Error ? (e.stack ?? e.message) : String(e) });
  }
});
