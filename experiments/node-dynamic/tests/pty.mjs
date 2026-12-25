// usage: node pty.mjs <node-pty's directory>
// Opens terminals with node-pty, runs commands in them and reads what they write.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const pty = createRequire(import.meta.url)(process.argv[2]);
const run = (file, args, options = {}, use = () => {}) =>
  new Promise((resolve) => {
    const terminal = pty.spawn(file, args, { name: "xterm", cols: 91, rows: 23, cwd: "/tmp", env: process.env, ...options });
    let output = "";
    terminal.onData((data) => (output += data));
    terminal.onExit((status) => resolve({ ...status, output, pid: terminal.pid }));
    use(terminal, () => output);
  });
const until = async (condition, what) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
};

const plain = await run("/bin/sh", ["-c", "tty; stty size; pwd; echo $GREETING; ls -l /proc/self/fd | wc -l; exit 3"], {
  env: { ...process.env, GREETING: "hello" },
});
console.log(JSON.stringify(plain.output));
assert.match(plain.output, /^\/dev\/pts\/\d+\r\n23 91\r\n\/tmp\r\nhello\r\n/);
assert.equal(plain.exitCode, 3);

const shell = await run("/bin/sh", ["-i"], {}, async (terminal, output) => {
  await until(() => /[#$] $/.test(output()), "the prompt");
  terminal.write("echo $((6 * 7))\r");
  await until(() => /\r\n42\r\n/.test(output()), "the answer");
  terminal.resize(120, 40);
  terminal.write("stty size\r");
  await until(() => output().includes("40 120"), "the new size");
  terminal.write("sleep 100\r");
  await until(() => /sleep/.test(terminal.process), "the foreground process");
  terminal.write("\x03");
  terminal.write("echo after $?\r");
  await until(() => output().includes("after 130"), "Ctrl-C");
  terminal.write("exit 5\r");
});
assert.equal(shell.exitCode, 5);

const killed = await run("/bin/sleep", ["100"], {}, (terminal) => setTimeout(() => terminal.kill("SIGKILL"), 200));
assert.equal(killed.signal, 9);
assert.throws(() => pty.spawn("/no/such/file", [], {}), /No such file/);

const many = await Promise.all(Array.from({ length: 8 }, (_, i) => run("/bin/sh", ["-c", `echo n${i}; seq 2000 | tail -1`])));
many.forEach(({ output }, i) => assert.equal(output, `n${i}\r\n2000\r\n`));
const big = await run("/bin/sh", ["-c", "seq 100000"]);
assert.equal(big.output.length, 688895);
console.log("node-pty: works");
