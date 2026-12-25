// Compiles each .wat file to a TypeScript module beside it whose default export
// is the module's bytes. The outputs are ignored by git.
import { execFileSync } from "node:child_process";
import { globSync, writeFileSync } from "node:fs";

for (const file of globSync("{src,test}/**/*.wat")) {
  const bytes = execFileSync("wasm-tools", ["parse", file]);
  writeFileSync(`${file}.ts`, `export default Uint8Array.of(${bytes.join(", ")});\n`);
}
