// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type Artifact, fetch, file, host, merge, tree } from "../../../build/index.ts";
import { lib, php } from "../../index.ts";

async function start(t: test.TestContext, files: Record<string, Artifact>) {
  const { options } = await fixture(t);
  return boot(t, merge(php(), tree(files)), options);
}

async function run(t: test.TestContext, script: string) {
  const guest = await start(t, { "/test.php": host(new URL(`./${script}`, import.meta.url)) });
  const lines = (await guest.text(["php", "/test.php"])).trimEnd().split("\n");
  for (const line of lines) t.diagnostic(line);
  assert.deepEqual(
    lines.filter((line) => !line.startsWith("ok ")),
    ["done"],
  );
}

test("php's language and extensions work", (t) => run(t, "core.php"));
test("php starts programs every way it can", (t) => run(t, "processes.php"));

test("php serves pages with its own server", async (t) => {
  const guest = await start(t, {});
  await guest.sh(`mkdir /tmp/www; echo '<?= "hello ", $_GET["name"];' > /tmp/www/index.php`);
  await guest.sh("php -S 127.0.0.1:8000 -t /tmp/www > /tmp/log 2>&1 &");
  await guest.listening(8000);
  assert.equal(await guest.text(["wget", "-qO-", "http://127.0.0.1:8000/?name=php"]), "hello php");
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
  await guest.sh(
    "cd /app; COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_HOME=/tmp/home" +
      " php /composer.phar install --no-interaction --optimize-autoloader 2>&1",
  );
  await guest.sh("php -S 127.0.0.1:8000 -t /app /app/index.php > /tmp/log 2>&1 &");
  await guest.listening(8000);
  const url = "http://127.0.0.1:8000/notes";
  await guest.sh(
    `wget -qO- --post-data 'text=first' ${url}; wget -qO- --post-data 'text=se%26cond' ${url}`,
  );
  assert.deepEqual(JSON.parse(await guest.text(["wget", "-qO-", url])), [
    { id: 1, text: "first" },
    { id: 2, text: "se&cond" },
  ]);
  assert.equal(await guest.text(["wget", "-qO-", `${url}/2`]), "<p>se&amp;cond</p>");
  const missing = await guest.run(["wget", "-qO-", `${url}/3`]);
  assert.match(new TextDecoder().decode(missing.stderr), /404 Not Found/);
});
