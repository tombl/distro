// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { busybox, lib, python3 } from "../../index.ts";

async function start(t: TestContext, cpus = 2) {
  const { options } = await fixture(t);
  const file = (name: string) => host(new URL(name, import.meta.url));
  const root = merge(
    lib.install(python3(), busybox()),
    tree({ "/batteries.py": file("batteries.py"), "/processes.py": file("processes.py") }),
  );
  return boot(t, root, options, { cpus });
}

test("Python's libraries work: compression, SQLite, TLS, subprocesses and semaphores", async (t) => {
  const guest = await start(t);
  // The script connects to a server with this certificate, which it trusts
  // because the system does.
  await guest.sh(`
    openssl req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
      -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost \
      -addext subjectAltName=DNS:localhost 2>/dev/null
    cat cert.pem >> /etc/ssl/cert.pem`);
  const { status, stderr } = await guest.run(["python3", "/batteries.py"], {
    env: { TERM: "xterm" },
  });
  assert.equal(new TextDecoder().decode(stderr), "");
  assert.equal(status.code, 0);
});

for (const cpus of [1, 2]) {
  test(`multiprocessing shares work with other interpreters on ${cpus} CPUs`, async (t) => {
    const guest = await start(t, cpus);
    assert.equal(await guest.text(["python3", "/processes.py"]), "");
  });
}

test("the prompt edits lines, and modules are precompiled", async (t) => {
  const guest = await start(t);
  const child = await guest.spawn(["python3", "-q"], {
    env: { TERM: "xterm", PYTHON_BASIC_REPL: "1" },
    terminal: true,
  });
  const screen = new Screen(child);
  await screen.expect(/>>> $/);
  // The left arrow, then Ctrl-K, erase the "9" and what follows it.
  await screen.type("print(6*79)\x1b[D\x1b[D\x0b)\n");
  await screen.expect(/^42\r$/m);
  await screen.expect(/>>> $/);
  await screen.type("exit()\n");
  await screen.ended;
  assert.equal((await child.status).code, 0, screen.output);

  assert.match(
    await guest.text(["python3", "-c", "import json; print(json.__cached__)"]),
    /^\/usr\/lib\/python3\.13\/json\/__pycache__\/__init__\.cpython-313\.pyc\n$/,
  );
  // What extension builds and tools ask for names nothing of the build machine.
  const cc = "import sysconfig; print(sysconfig.get_config_var('CC'))";
  assert.match(await guest.text(["python3", "-c", cc]), /^cc\b/);
});
