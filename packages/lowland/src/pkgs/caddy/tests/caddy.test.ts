// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, caddy, lib, openssl } from "../../index.ts";
import pin from "../source.json" with { type: "json" };

// Its own certificate authority signs the first site. The second is what a
// server of an application would be, behind a proxy.
const CONFIG = `{
  admin off
  skip_install_trust
  storage file_system /tmp/state
}
https://localhost:8443 {
  tls internal
  root * /tmp/www
  encode gzip
  file_server
  handle_path /app/* {
    reverse_proxy 127.0.0.1:8081
  }
}
http://:8081 {
  bind 127.0.0.1
  respond "path {path}"
}
`;

test("caddy serves files and a proxy over HTTPS", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), caddy(), openssl()), options, { cpus: 2 });
  assert.match(await guest.text(["caddy", "version"]), new RegExp(`^v${pin.version}\n`));

  await guest.sh("ip link set lo up; echo 127.0.0.1 localhost > /etc/hosts; mkdir www");
  await guest.fs.writeTextFile("/tmp/www/index.html", "served by caddy\n".repeat(100));
  await guest.fs.writeTextFile("/tmp/Caddyfile", CONFIG);
  const server = await guest.spawn(["caddy", "run", "--config", "Caddyfile"], {
    cwd: "/tmp",
    env: { HOME: "/tmp" },
    stdio: ["null", "null", "null"],
  });
  await guest.listening(8443);
  await guest.sh("until test -s state/certificates/local/*/*.crt; do sleep 0.1; done");
  // The client fails unless the certificate is right for the name.
  const get = (path: string, header = "Accept: */*") =>
    guest.sh(`
      printf 'GET ${path} HTTP/1.1\\r\\nHost: localhost:8443\\r\\n${header}\\r\\nConnection: close\\r\\n\\r\\n' |
        openssl s_client -quiet -verify_return_error -verify_hostname localhost \\
          -CAfile state/pki/authorities/local/root.crt \\
          -servername localhost -connect 127.0.0.1:8443 2> /dev/null`);
  assert.match(await get("/"), /^HTTP\/1\.1 200 OK\r\n[^]*\r\n\r\nserved by caddy\n/);
  assert.match(await get("/", "Accept-Encoding: gzip"), /\r\nContent-Encoding: gzip\r\n/);
  assert.match(await get("/app/hello"), /^HTTP\/1\.1 200 OK\r\n[^]*\r\n\r\npath \/hello$/);
  assert.match(await get("/missing"), /^HTTP\/1\.1 404 /);

  server.kill("SIGTERM");
  assert.equal((await server.status).code, 0);
});
