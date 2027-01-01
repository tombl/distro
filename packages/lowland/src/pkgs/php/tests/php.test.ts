// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type Artifact, fetch, file, host, merge, tree } from "../../../build/index.ts";
import { lib, php } from "../../index.ts";

async function start(t: test.TestContext, files: Record<string, Artifact> = {}) {
  const { options } = await fixture(t);
  return boot(t, merge(php(), tree(files)), options);
}

async function run(t: test.TestContext, script: string) {
  const guest = await start(t, { "/test.php": host(new URL(`./${script}`, import.meta.url)) });
  const lines = (await guest.text(["php", "/test.php"])).trimEnd().split("\n");
  assert.deepEqual(
    lines.filter((line) => !line.startsWith("ok ")),
    ["done"],
  );
}

test("php's language and extensions work", (t) => run(t, "core.php"));
test("php starts programs with exec, popen and proc_open", (t) => run(t, "processes.php"));
test("pcntl_fork resumes PHP frames and refuses unsupported stacks", (t) => run(t, "fork.php"));

test("Zend catches recursive __toString on the main stack and in a fiber", async (t) => {
  const guest = await start(t, {
    "/test.php": file(`<?php
class Endless { function __toString() { return "$this"; } }
$recurse = fn() => (string) new Endless;
try { $recurse(); } catch (Error $e) { echo $e->getMessage(), "\\n"; }
(new Fiber(function () use ($recurse) {
  try { $recurse(); } catch (Error $e) { echo $e->getMessage(), "\\n"; }
}))->start();
`),
  });
  const lines = (await guest.text(["php", "/test.php"])).trimEnd().split("\n");
  assert.equal(lines.length, 2);
  for (const line of lines) assert.match(line, /^Maximum call stack size of \d+ bytes/);
});

test("php -a is a prompt on a terminal", async (t) => {
  const guest = await start(t);
  const child = await guest.spawn(["php", "-a"], { env: { TERM: "xterm" }, terminal: true });
  const shown = new Response(child.stdout).text();
  const input = child.stdin.getWriter();
  await input.write(
    new TextEncoder().encode(
      'echo 6 * 7, "\\n";\nfunction f() {\nreturn "two lines";\n}\necho f();\nexit\n',
    ),
  );
  assert.equal((await child.status).code, 0, await shown);
  const text = await shown;
  assert.match(text, /php > /);
  assert.match(text, /^42\r?$/m);
  assert.match(text, /php { /);
  assert.match(text, /^two lines/m);
});

test("OPcache keeps compiled scripts in files", async (t) => {
  const guest = await start(t, { "/test.php": file('<?php echo "from ", __FILE__;') });
  const cached = [
    "php",
    "-d",
    "opcache.enable_cli=1",
    "-d",
    "opcache.file_cache_only=1",
    "-d",
    "opcache.file_cache=/tmp/cache",
    "/test.php",
  ];
  await guest.fs.mkdir("/tmp/cache");
  assert.equal(await guest.text(cached), "from /test.php");
  assert.match(await guest.text(["find", "/tmp/cache", "-type", "f"]), /\/test\.php\.bin\n$/);
  assert.equal(await guest.text(cached), "from /test.php");
});

test("php serves pages with its own server", async (t) => {
  const guest = await start(t, {
    "/www/index.php": file('<?php echo "hello ", $_GET["name"];'),
    "/www/style.css": file("body {}"),
  });
  await guest.spawn(["php", "-S", "127.0.0.1:8000", "-t", "/www"]);
  await guest.listening(8000);
  assert.equal(await guest.text(["wget", "-qO-", "http://127.0.0.1:8000/?name=php"]), "hello php");
  assert.equal(await guest.text(["wget", "-qO-", "http://127.0.0.1:8000/style.css"]), "body {}");
});

test("the server's workers answer at the same time", async (t) => {
  // The outer request cannot finish until a different worker answers it.
  const guest = await start(t, {
    "/www/index.php": file(`<?php
if (isset($_GET["inner"])) {
    echo getmypid();
} else {
    ini_set("default_socket_timeout", "10");
    echo getmypid(), " ", file_get_contents("http://127.0.0.1:8000/?inner");
}
`),
  });
  const server = await guest.spawn(["php", "-S", "127.0.0.1:8000", "-t", "/www"], {
    env: { PHP_CLI_SERVER_WORKERS: "2" },
  });
  await guest.listening(8000);
  const pids = await guest.text(["wget", "-qO-", "http://127.0.0.1:8000/"]);
  assert.match(pids, /^\d+ \d+$/);
  const [outer, inner] = pids.split(" ");
  assert.notEqual(outer, inner);
  await server.kill("SIGTERM");
  await server.status;
});

test("Composer installs a framework, and an app on it answers requests", async (t) => {
  const guest = await start(t, {
    "/composer.phar": fetch(
      "https://getcomposer.org/download/2.11.4/composer.phar",
      "sha256-Vk6O8cCfCNPjJEtlLmE3nuUVOo6gFN684EkKyfgeyN4=",
    ),
    "/flight": lib.source({
      url: "https://github.com/flightphp/core/archive/refs/tags/v3.19.6.tar.gz",
      integrity: "sha256-FLZY9XwebmlUCWzoPIfN4Ptv5i0GQHlHZZQjGPF0zpA=",
    }),
    "/app/index.php": host(new URL("./app.php", import.meta.url)),
    "/app/composer.json": file(
      JSON.stringify({
        repositories: [
          { "packagist.org": false },
          {
            type: "path",
            url: "/flight",
            options: { symlink: false, versions: { "flightphp/core": "3.19.6" } },
          },
        ],
        require: { "flightphp/core": "^3.19", "ext-pdo_sqlite": "*" },
      }),
    ),
  });
  const install = await guest.run(
    ["php", "/composer.phar", "install", "--no-interaction", "--optimize-autoloader"],
    { cwd: "/app", env: { COMPOSER_ALLOW_SUPERUSER: "1", COMPOSER_HOME: "/tmp/home" } },
  );
  assert.ok(install.status.success, new TextDecoder().decode(install.stderr));
  await guest.spawn(["php", "-S", "127.0.0.1:8000", "-t", "/app", "/app/index.php"]);
  await guest.listening(8000);
  const url = "http://127.0.0.1:8000/notes";
  for (const text of ["first", "se%26cond"])
    await guest.text(["wget", "-qO-", "--post-data", `text=${text}`, url]);
  assert.deepEqual(JSON.parse(await guest.text(["wget", "-qO-", url])), [
    { id: 1, text: "first" },
    { id: 2, text: "se&cond" },
  ]);
  assert.equal(await guest.text(["wget", "-qO-", `${url}/2`]), "<p>se&amp;cond</p>");
  const missing = await guest.run(["wget", "-qO-", `${url}/3`]);
  assert.match(new TextDecoder().decode(missing.stderr), /404 Not Found/);
});
