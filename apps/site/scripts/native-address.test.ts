// SPDX-License-Identifier: MIT
// The C and Python clients must agree on which display addresses are valid.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { resolve } from "node:path";
import { after, test } from "node:test";

const packages = resolve(import.meta.dirname, "../../../packages/lowland/src/pkgs");
const directory = mkdtempSync("/tmp/lowland-address-");
after(() => rmSync(directory, { recursive: true }));

const longest = "/" + "x".repeat(107 - "//display-1".length) + "/display-1";
const cases: Record<string, string> = {
  "vsock:2:1": "vsock 2 1",
  "vsock:2:7000": "vsock 2 7000",
  "vsock:2:0000007000": "vsock 2 7000",
  "vsock:2:4294967294": "vsock 2 4294967294",
  "vsock:2:4294967295": "invalid",
  "vsock:2:4294967296": "invalid",
  "vsock:2:00000007000": "invalid",
  "vsock:2:0": "invalid",
  "vsock:2:": "invalid",
  "vsock:2:-1": "invalid",
  "vsock:2: 1": "invalid",
  "vsock:2:7000x": "invalid",
  "vsock:2:7000\n": "invalid",
  "vsock:3:7000": "invalid",
  "unix:/tmp/lowland-aB3_x/display-7000": "unix /tmp/lowland-aB3_x/display-7000",
  "unix:/run/user/1000/a.b/display-0": "unix /run/user/1000/a.b/display-0",
  "unix:/display-1": "unix /display-1",
  ["unix:" + longest]: "unix " + longest,
  ["unix:/x" + longest.slice(1)]: "invalid",
  ["unix:/" + "x".repeat(9000) + "/display-1"]: "invalid",
  "": "invalid",
  "unix:": "invalid",
  "unix:/": "invalid",
  "unix:display-1": "invalid",
  "unix:tmp/display-1": "invalid",
  "unix:./display-1": "invalid",
  "unix:/tmp/display-": "invalid",
  "unix:/tmp/display-1/": "invalid",
  "unix:/tmp/display-1x": "invalid",
  "unix:/tmp/display-1/other": "invalid",
  "unix:/tmp/xdisplay-1": "invalid",
  "unix:/run/user/1000/bus": "invalid",
  "unix:/var/run/docker.sock": "invalid",
  "unix:/tmp/../run/display-1": "invalid",
  "unix:/tmp/./display-1": "invalid",
  "unix:/tmp/.hidden/display-1": "invalid",
  "unix:/tmp//display-1": "invalid",
  "unix://tmp/display-1": "invalid",
  "unix:/tmp/display-1\n": "invalid",
  "unix:/tmp/a\nb/display-1": "invalid",
  "unix:/tmp/a b/display-1": "invalid",
  "unix:/tmp/é/display-1": "invalid",
  "unix:/tmp/display-١": "invalid",
  "UNIX:/tmp/display-1": "invalid",
  "http://localhost/": "invalid",
};

test("C", () => {
  writeFileSync(
    directory + "/probe.c",
    `#include <stdio.h>
#include "view.h"
int main(int argc, char **argv) {
	for (int i = 1; i < argc; i++) {
		union view_address a;
		socklen_t size = view_address(argv[i], &a);
		if (!size) puts(errno == EINVAL ? "invalid" : "errno");
		else if (a.any.sa_family == AF_VSOCK) printf("vsock %u %u\\n", a.vsock.svm_cid, a.vsock.svm_port);
		else printf("unix %s\\n", a.local.sun_path);
	}
}
`,
  );
  const probe = directory + "/probe";
  const flags = ["-Wall", "-Wextra", "-Werror", "-fsanitize=address,undefined"];
  execFileSync("cc", [...flags, "-I", packages + "/view", probe + ".c", "-o", probe]);
  const output = execFileSync(probe, Object.keys(cases), { encoding: "utf8" });
  assert.deepEqual(output.trimEnd().split("\n"), Object.values(cases));
});

test("Python", () => {
  const program = `
import json, socket, sys
from lowland_view import _parse
for display in json.load(sys.stdin):
    try:
        family, address = _parse(display)
        print("vsock %d %d" % address if family == socket.AF_VSOCK else "unix " + address)
    except ValueError:
        print("invalid")
`;
  const output = execFileSync("python3", ["-B", "-c", program], {
    encoding: "utf8",
    env: { ...process.env, PYTHONPATH: packages + "/python-view" },
    input: JSON.stringify(Object.keys(cases)),
  });
  assert.deepEqual(output.trimEnd().split("\n"), Object.values(cases));
});

test("both clients offer a URL on a Unix socket and see it close", async (t) => {
  const view = directory + "/view";
  execFileSync("cc", ["-I", packages + "/view", packages + "/view/view.c", "-o", view]);
  const path = directory + "/display-1";
  const server = createServer({ allowHalfOpen: true }).listen(path);
  await once(server, "listening");
  t.after(() => server.close());
  const url = "http://localhost:1234/?a=b#c";
  const program = `from lowland_view import view_open\nassert view_open(${JSON.stringify(url)}).recv(1) == b""`;
  for (const [command, ...args] of [
    [view, url],
    ["python3", "-B", "-c", program],
  ]) {
    const connected = once(server, "connection") as Promise<[Socket]>;
    const child = spawn(command!, args, {
      stdio: "inherit",
      env: {
        ...process.env,
        LOWLAND_DISPLAY: "unix:" + path,
        PYTHONPATH: packages + "/python-view",
      },
    });
    const exited = once(child, "exit");
    const [socket] = await connected;
    const [line] = await once(socket, "data");
    assert.equal(String(line), url + "\n");
    assert.equal(child.exitCode, null);
    socket.destroy();
    assert.deepEqual(await exited, [0, null]);
  }
});
