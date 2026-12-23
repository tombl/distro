// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { tree } from "../src/build/index.ts";
import { shellOptions } from "../src/cli/shell.ts";
import { closeTerminals, Terminal } from "./pty.ts";

const program = fileURLToPath(new URL("shell-build.ts", import.meta.url));
const PROMPT = /# $/;

function build(...args: string[]) {
  return new Terminal([process.execPath, program, ...args], { rows: 33, columns: 91 });
}

after(closeTerminals);

describe("a build shell", () => {
  it("opens instead of the command, with its mounts, environment and directory", async () => {
    await using terminal = build("instead");
    let at = await terminal.waitFor(/suspended\r\n/);
    at = await terminal.waitFor(PROMPT, at);
    terminal.type("tty; stty size; echo $PWD $DEMO $CORES $out; cat input; ls /out\r");
    at = await terminal.waitFor(
      /\/dev\/pts\/\d+\r\n33 91\r\n\/build yes 4 \/out\/out\r\nfrom src\r\nls: \/out: No such file/,
      at,
    );
    // The usual scratch mounts are there, and Ctrl-C belongs to the guest.
    terminal.type("echo > /tmp/x && echo > $CCACHE_DIR/x && echo $((6 * 7)) && cat\r");
    at = await terminal.waitFor(/42\r\n/, at);
    terminal.type("\x03");
    at = await terminal.waitFor(PROMPT, at);
    terminal.type("exit 3\r");
    await terminal.waitFor(/resumed\r\nshell exit 3\r\n/, at);
    assert.deepEqual(await terminal.exited, { code: 0, restored: true });
  });

  it("opens after the command without changing its output, sharing its compiler cache", async () => {
    await using terminal = build("after");
    let at = await terminal.waitFor(/suspended\r\n/);
    at = await terminal.waitFor(PROMPT, at);
    terminal.type(
      "cat $out/result; echo edited > $out/result; echo > $CCACHE_DIR/edited; echo wrote\r",
    );
    at = await terminal.waitFor(/from src\r\nwrote\r\n/, at);
    terminal.type("exit 3\r");
    const result = String.raw`result "from src\\n" cache `;
    await terminal.waitFor(
      new RegExp(`resumed\r\n${result}""\r\n${result}""\r\n${result}"built\\\\nedited\\\\n"\r\n`),
      at,
    );
    assert.deepEqual(await terminal.exited, { code: 0, restored: true });
  });

  it("can power its machine off once the output is captured", async () => {
    await using terminal = build("after");
    const at = await terminal.waitFor(PROMPT, await terminal.waitFor(/suspended\r\n/));
    terminal.type("poweroff -f\r");
    await terminal.waitFor(/resumed\r\nresult "from src\\n"/, at);
    assert.deepEqual(await terminal.exited, { code: 0, restored: true });
  });

  it("opens where a dependency failed and keeps its error", async () => {
    await using terminal = build("on-error", "echo partial > $out/partial; echo broken; exit 9");
    let at = await terminal.waitFor(/suspended\r\ndemo-1: exit code 9\r\nbroken\r\n/);
    at = await terminal.waitFor(PROMPT, at);
    terminal.type("cat $out/partial\r");
    at = await terminal.waitFor(/partial\r\n[^]*# $/, at);
    terminal.type("exit\r");
    await terminal.waitFor(/resumed\r\nerror demo-1: exit code 9\r?\nbroken/, at);
    assert.deepEqual(await terminal.exited, { code: 0, restored: true });
  });

  it("opens after a command that failed", async () => {
    await using terminal = build("after", "exit 9");
    const at = await terminal.waitFor(
      PROMPT,
      await terminal.waitFor(/suspended\r\ndemo-1: exit code 9\r\n/),
    );
    terminal.type("exit\r");
    await terminal.waitFor(/resumed\r\nerror demo-1: exit code 9/, at);
    assert.deepEqual(await terminal.exited, { code: 0, restored: true });
  });

  it("closes and restores the terminal when the build is cancelled", async () => {
    await using terminal = build("on-error", "exit 9");
    const at = await terminal.waitFor(PROMPT, await terminal.waitFor(/suspended\r\n/));
    terminal.signal("SIGTERM");
    await terminal.waitFor(/resumed\r\nerror demo-1: exit code 9/, at);
    assert.deepEqual(await terminal.exited, { code: 0, restored: true });
  });

  it("needs a terminal", () => {
    // Node runs each test file with its standard I/O on pipes.
    assert.throws(
      () => shellOptions("on-error", tree({}), () => () => {}),
      /--shell needs stdin and stdout to be a terminal/,
    );
  });
});
