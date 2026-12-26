// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { pythonView } from "../../index.ts";

const PROGRAM = `
import socket
from lowland_view import view_open
with view_open("http://localhost:8765/") as view:
    print(view.recv(1))  # until the view is closed
# A display that a program in the guest provides.
with socket.create_server("/tmp/display-1", family=socket.AF_UNIX) as server:
    with view_open("http://localhost/", "unix:/tmp/display-1"):
        with server.accept()[0] as page:
            print(page.recv(100))
try:
    view_open("http://localhost/", "tcp:2:7")
except ValueError as error:
    print(error)
`;

test("Python opens a page on the display, and waits for it to close", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, pythonView(), options);
  let line = "";
  guest.vsock.listen(7, async (connection) => {
    while (!line.endsWith("\n")) line += new TextDecoder().decode(await connection.read());
  });
  const { status, stdout, stderr } = await guest.run(["python3", "-c", PROGRAM], {
    env: { LOWLAND_DISPLAY: "vsock:2:7" },
  });
  assert.equal(status.code, 0, new TextDecoder().decode(stderr));
  assert.equal(
    new TextDecoder().decode(stdout),
    "b''\nb'http://localhost/\\n'\ninvalid display address\n",
  );
  assert.equal(line, "http://localhost:8765/\n");
});
