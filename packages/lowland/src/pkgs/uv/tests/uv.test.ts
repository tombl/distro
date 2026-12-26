// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { host, merge, tree } from "../../../build/index.ts";
import { busybox, lib, python3, uv } from "../../index.ts";

test("uv builds, locks, installs and runs Python packages", async (t) => {
  const { options } = await fixture(t);
  const root = merge(
    lib.install(busybox(), python3(), uv()),
    tree({ "/index.py": host(new URL("index.py", import.meta.url)) }),
  );
  const guest = await boot(t, root, options, { cpus: 4 });
  assert.match(await guest.text(["uv", "--version"]), /^uv 0\.14\.0/);
  // The cache is beside what is installed from it, for hard links.
  const sh = (script: string) =>
    guest.sh(`
      export HOME=/tmp UV_CACHE_DIR=/tmp/cache UV_PYTHON_DOWNLOADS=never UV_NO_PROGRESS=1
      export SSL_CERT_FILE=/tmp/cert.pem UV_DEFAULT_INDEX=https://localhost:8443/
      ${script}`);

  await t.test("builds a package", async () => {
    await sh(`
      uv init --quiet --vcs=none --lib greeting
      cat > greeting/src/greeting/__init__.py <<'END'
def hello(name):
    return f"Hello, {name}"
def main():
    print(hello("command"))
END
      printf '[project.scripts]\\ngreet = "greeting:main"\\n' >> greeting/pyproject.toml
      mkdir -p index/greeting
      uv build --quiet --wheel --out-dir index/greeting greeting
    `);
    assert.equal(await sh("ls index/greeting"), "greeting-0.1.0-py3-none-any.whl\n");
  });

  await guest.sh(`
    echo '127.0.0.1 localhost' > /etc/hosts
    openssl req -new -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes \
      -keyout key.pem -out cert.pem -days 1 -subj /CN=localhost \
      -addext subjectAltName=DNS:localhost -addext basicConstraints=critical,CA:FALSE 2>/dev/null
  `);
  await guest.spawn(["python3", "/index.py"], {
    cwd: "/tmp/index",
    stdio: ["null", "null", "null"],
  });
  await guest.listening(8443);

  await t.test("installs it from an index into an environment, over TLS", async () => {
    await sh("uv venv --quiet env");
    const install = "VIRTUAL_ENV=/tmp/env uv pip install --quiet greeting";
    // It checks the server's certificate.
    assert.match(
      await sh(`unset SSL_CERT_FILE; UV_HTTP_RETRIES=0 ${install} 2>&1 && echo installed || true`),
      /certificate/,
    );
    await sh(install);
    assert.equal(await guest.text(["/tmp/env/bin/greet"]), "Hello, command\n");
  });

  await t.test("locks a project, and makes its environment again from the cache", async () => {
    await sh(`
      uv init --quiet --vcs=none app && cd app
      uv add --quiet greeting
      echo 'import greeting; print(greeting.hello("project"))' > main.py
    `);
    assert.equal(await sh("cd app && uv run --quiet main.py"), "Hello, project\n");
    assert.match(await sh("cat app/uv.lock"), /greeting-0\.1\.0-py3-none-any\.whl/);
    await sh("cd app && rm -r .venv && uv sync --quiet --locked --offline");
    assert.equal(await sh("app/.venv/bin/greet"), "Hello, command\n");
  });
});
