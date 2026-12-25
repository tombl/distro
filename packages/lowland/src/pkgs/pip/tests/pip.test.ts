// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { busybox, lib, pip } from "../../index.ts";

const WHEEL = "greeting-1.0-py3-none-any.whl";

test("pip installs a wheel from an index, then from its cache and from a file", async (t) => {
  const { options } = await fixture(t);
  const index = host(new URL("./index.py", import.meta.url));
  const root = merge(lib.install(pip(), busybox()), tree({ "/index.py": index }));
  const guest = await boot(t, root, options, { cpus: 2 });
  await guest.spawn(["python3", "/index.py", "/tmp/requests"]);
  await guest.listening(8000);

  // pip only caches what comes over HTTPS or from a trusted host.
  const install = `pip install --no-color --disable-pip-version-check --root-user-action=ignore \
    --index-url http://127.0.0.1:8000/simple/ --trusted-host 127.0.0.1:8000`;
  const requests = () => guest.fs.readTextFile("/tmp/requests");
  assert.match(await guest.sh(`${install} greeting`), /^Successfully installed greeting-1\.0$/m);
  assert.equal(await guest.text(["greet"]), "Hello from a wheel\n");
  assert.equal(await requests(), `/simple/greeting/\n/${WHEEL}\n`);

  assert.match(
    await guest.sh("pip uninstall --yes --root-user-action=ignore greeting"),
    /uninstalled/,
  );
  await assert.rejects(guest.text(["greet"]));
  assert.match(await guest.sh(`${install} greeting`), /Using cached greeting/);
  assert.equal(await guest.text(["greet"]), "Hello from a wheel\n");
  assert.doesNotMatch((await requests()).replace(`/${WHEEL}\n`, ""), /\.whl/);

  await guest.sh(`wget -q http://127.0.0.1:8000/${WHEEL}
    pip install --no-index --target /tmp/target ./${WHEEL}`);
  assert.equal(
    await guest.text([
      "python3",
      "-c",
      "import sys; sys.path[:0] = ['/tmp/target']; import greeting; print(greeting.__file__)",
    ]),
    "/tmp/target/greeting.py\n",
  );
});

test("pip leaves itself to the package it came in", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(pip(), busybox()), options, { cpus: 2 });
  const { status, stderr } = await guest.run(["pip", "uninstall", "--yes", "pip"]);
  assert.notEqual(status.code, 0);
  assert.match(new TextDecoder().decode(stderr), /no RECORD file was found for pip/);
});
