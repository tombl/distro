// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type Artifact, fetch, host, merge, tree } from "../../../build/index.ts";
import { php } from "../../index.ts";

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

test("Composer checks a project and writes its autoloader", async (t) => {
  const guest = await start(t, {
    "/composer.phar": fetch(
      "https://getcomposer.org/download/2.11.4/composer.phar",
      "sha256-Vk6O8cCfCNPjJEtlLmE3nuUVOo6gFN684EkKyfgeyN4=",
    ),
  });
  const composer =
    "COMPOSER_ALLOW_SUPERUSER=1 COMPOSER_HOME=/tmp/home php /composer.phar --no-interaction";
  assert.match(await guest.sh(`${composer} --version`), /Composer version 2\.11\.4 /);
  await guest.sh("mkdir -p /tmp/app/src");
  await guest.fs.writeTextFile(
    "/tmp/app/composer.json",
    JSON.stringify({
      name: "lowland/app",
      description: "A test",
      license: "MIT",
      autoload: { "psr-4": { "App\\": "src/" } },
    }),
  );
  await guest.fs.writeTextFile(
    "/tmp/app/src/Hello.php",
    "<?php namespace App; class Hello { function __toString() { return 'autoloaded'; } }",
  );
  await guest.sh(
    `cd /tmp/app; ${composer} validate --strict; ${composer} dump-autoload --optimize`,
  );
  assert.equal(
    await guest.text(["php", "-r", "require '/tmp/app/vendor/autoload.php'; echo new App\\Hello;"]),
    "autoloaded",
  );
});
