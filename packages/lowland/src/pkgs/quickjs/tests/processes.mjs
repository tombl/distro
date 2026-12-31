// SPDX-License-Identifier: MIT

import * as os from "qjs:os";
import * as std from "qjs:std";

function equal(actual, expected) {
  if (actual !== expected) throw new Error(`${actual} is not ${expected}`);
}

function message(run) {
  try {
    run();
  } catch (error) {
    return error.message;
  }
  throw new Error("nothing thrown");
}

equal(os.exec(["true"]), 0);
equal(os.exec(["/bin/sh", "-c", "exit 7"], { usePath: false }), 7);
equal(os.exec(["sh", "-c", "exit 4"], { file: "/bin/busybox", usePath: false }), 4);

// In the background, with a directory, environment and output of its own, and
// without the parent's end of the pipe.
const [read, write] = os.pipe();
const script = `test ! -e /proc/self/fd/${write} && echo "$WORD:$(pwd)"`;
const pid = os.exec(["sh", "-c", script], {
  block: false,
  cwd: "/usr",
  env: { WORD: "hello", PATH: "/usr/bin:/bin" },
  stdout: write,
});
os.close(write);
const output = std.fdopen(read, "r");
equal(output.getline(), "hello:/usr");
equal(output.getline(), null);
const [waited, status] = os.waitpid(pid, 0);
equal(waited, pid);
equal(status, 0);

equal(message(() => os.exec(["/missing"], { usePath: false })).startsWith("posix_spawn:"), true);
equal(message(() => os.exec(["true"], { uid: 0 })).includes("not supported"), true);

std.out.puts("ok\n");
