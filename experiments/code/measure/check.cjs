// Checks TypeScript's own DOM and ES declarations: check.cjs TYPESCRIPT.JS ROUNDS
const [path, rounds] = process.argv.slice(2);
const now = () => performance.now();
let at = now();
const lap = () => Math.round(-at + (at = now()));
const ts = require(path);
const out = { load: lap(), rounds: [] };
for (let i = 0; i < Number(rounds); i++) {
  lap();
  const options = { strict: true, skipLibCheck: false, noEmit: true, types: [], lib: ["lib.es2022.d.ts", "lib.dom.d.ts"] };
  const program = ts.createProgram([path.replace(/[^/]*$/, "lib.es5.d.ts")], options);
  const parse = lap();
  program.getTypeChecker();
  const bind = lap();
  const errors = program.getGlobalDiagnostics().length + program.getSemanticDiagnostics().length;
  out.rounds.push({ parse, bind, check: lap(), errors });
}
console.log(JSON.stringify(out));
