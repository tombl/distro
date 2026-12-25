// SPDX-License-Identifier: MIT

import type { System } from "./guest.ts";

/**
 * Serves the files in a directory of the guest on https://127.0.0.1:`port`,
 * with a certificate from a test authority that nothing in the guest trusts
 * yet. The guest needs the `openssl` package.
 */
export async function serve_https(guest: System, directory: string, port: number) {
  const key = "-newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes";
  await guest.sh(`
    mkdir -p /tmp/tls && cd /tmp/tls
    openssl req -x509 ${key} -keyout ca.key -out ca.pem -days 1 -subj '/CN=Test authority' \
      -addext keyUsage=critical,keyCertSign
    openssl req -x509 ${key} -keyout server.key -out server.pem -days 1 -subj /CN=localhost \
      -CA ca.pem -CAkey ca.key -addext basicConstraints=critical,CA:FALSE \
      -addext subjectAltName=IP:127.0.0.1`);
  const accept = ["-accept", String(port), "-key", "/tmp/tls/server.key"];
  await guest.spawn(
    ["openssl", "s_server", "-WWW", ...accept, "-cert", "/tmp/tls/server.pem"],
    // It quits once its input ends.
    { cwd: directory, stdio: ["pipe", "null", "null"] },
  );
  await guest.listening(port);
  return {
    /** Adds the authority to the system's certificates. */
    trust: () => guest.sh("cat /tmp/tls/ca.pem >> /etc/ssl/cert.pem"),
  };
}
