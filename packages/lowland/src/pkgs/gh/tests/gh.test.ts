// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, caddy, gh, lib } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

const HOST = "127.0.0.1";
const API = `https://${HOST}/api/v3/repos/lowland/demo`;

test("gh reads a GitHub server's API and downloads a release", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), caddy(), gh()), options, { cpus: 2 });
  assert.match(await guest.text(["gh", "--version"]), new RegExp(`^gh version ${pin.version}\n`));

  // Files stand in for a GitHub Enterprise server.
  const release = {
    id: 1,
    tag_name: "v1",
    name: "First",
    draft: false,
    assets: [{ id: 7, name: "notes.txt", size: 12, state: "uploaded", url: `${API}/asset` }],
  };
  const files = "/tmp/www/api/v3/repos/lowland/demo";
  await guest.sh(`mkdir -p ${files}/releases/tags`);
  await guest.fs.writeTextFile(`${files}/info`, '{"full_name":"lowland/demo","stars":3}');
  await guest.fs.writeTextFile(`${files}/releases/tags/v1`, JSON.stringify(release));
  await guest.fs.writeTextFile(`${files}/asset`, "it runs here");
  await guest.text(["ip", "link", "set", "lo", "up"]);
  // Its certificate is from an authority of its own.
  await guest.fs.writeTextFile(
    "/tmp/Caddyfile",
    `{
  admin off
  auto_https disable_redirects
  skip_install_trust
  storage file_system /tmp/state
}
https://${HOST} {
  tls internal
  root * /tmp/www
  file_server
}
`,
  );
  await guest.spawn(["caddy", "run"], {
    cwd: "/tmp",
    env: { HOME: "/tmp" },
    stdio: ["null", "null", "null"],
  });
  await guest.listening(443);
  await guest.sh("until test -s state/certificates/local/*/*.crt; do sleep 0.1; done");
  const env = { GH_HOST: HOST, GH_ENTERPRISE_TOKEN: "secret", HOME: "/tmp", NO_COLOR: "1" };
  const run = async (...args: string[]) => {
    const { status, stdout, stderr } = await guest.run(["gh", ...args], { cwd: "/tmp", env });
    const decoder = new TextDecoder();
    return { code: status.code, output: decoder.decode(stdout), errors: decoder.decode(stderr) };
  };

  const info = ["api", "repos/lowland/demo/info", "--jq", ".stars + 1"];
  assert.match((await run(...info)).errors, /certificate signed by unknown authority/);
  await guest.sh(
    "mkdir -p /etc/ssl; cat state/pki/authorities/local/root.crt >> /etc/ssl/cert.pem",
  );
  assert.deepEqual(await run(...info), { code: 0, output: "4\n", errors: "" });

  const download = await run("release", "download", "v1", "-R", `${HOST}/lowland/demo`);
  assert.equal(download.code, 0, download.errors);
  assert.equal(await guest.fs.readTextFile("/tmp/notes.txt"), "it runs here");
});
