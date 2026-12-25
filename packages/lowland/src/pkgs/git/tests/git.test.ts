// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { serve_https } from "../../../../test/pkgs/https.ts";
import { git, lib, openssl } from "../../index.ts";

async function start(t: TestContext) {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(git(), openssl()), options);
  await guest.fs.mkdir("/root", { recursive: true });
  await guest.fs.writeTextFile(
    "/root/.gitconfig",
    "[user]\nname = Test\nemail = test@example.com\n[init]\ndefaultBranch = main\n",
  );
  return guest;
}

test("git commits, branches, merges, and runs hooks and a pager", async (t) => {
  const guest = await start(t);
  assert.equal(await guest.text(["git", "--version"]), "git version 2.55.0\n");
  await guest.sh(`
    git init -q repo && cd repo
    test -f .git/description
    echo hello > a.txt
    echo world > b.txt
    git add . && git commit -qm first
    test -z "$(git status --porcelain)"

    echo 'hello there' > a.txt
    git diff | grep -q '^+hello there'
    git commit -qam 'edit a'
    git checkout -qb feature
    echo feature >> b.txt
    git commit -qam 'edit b'
    git checkout -q main
    git merge -q --ff-only feature
    grep -q feature b.txt
  `);
  assert.equal(
    await guest.sh(`cd repo
      git checkout -qb other
      echo other | tee a.txt > c.txt
      git add . && git commit -qm other
      git checkout -q main
      echo main > a.txt
      git commit -qam main
      ! git merge other > /dev/null
      cat a.txt c.txt
      echo resolved > a.txt
      git add . && git commit -qm merged
      git tag -a v1.0 -m 'version 1.0'
      git describe
      git cat-file -p HEAD:a.txt`),
    "<<<<<<< HEAD\nmain\n=======\nother\n>>>>>>> other\nother\nv1.0\nresolved\n",
  );
  assert.equal(
    await guest.sh(`cd repo
      printf '#!/bin/sh\\necho hook ran >&2\\n' > .git/hooks/pre-commit
      chmod +x .git/hooks/pre-commit
      git commit -q --allow-empty -m hooked 2>&1`),
    "hook ran\n",
  );
  // Git only starts a pager on a terminal.
  const log = await guest.spawn(
    ["git", "-C", "/tmp/repo", "-c", "core.pager=sed s/^/paged:/", "log", "-1", "--format=%s"],
    { env: { TERM: "xterm" }, terminal: true },
  );
  assert.equal(await new Response(log.stdout).text(), "paged:hooked\r\n");
  assert.ok((await log.status).success);
});

test("git packs history with threads, and checks it", async (t) => {
  const guest = await start(t);
  const packs = await guest.sh(`
    git init -q repo && cd repo
    for i in $(seq 24); do
      { echo "file $i"; seq 400; echo "end $i"; } > file$i
      git add . && git commit -qm "commit $i"
    done
    git config pack.threads 2
    git repack -adq
    git fsck --strict --no-progress
    git gc -q
    git fsck --strict --no-progress
    test "$(git rev-list --count HEAD)" = 24
    git show HEAD:file1 | head -n 1 >&2
    ls .git/objects/pack/*.pack`);
  assert.match(packs, /^\S+\n$/);
});

test("git clones over HTTP and HTTPS, and remembers credentials", async (t) => {
  const guest = await start(t);
  await guest.sh(`
    ip link set lo up
    git init -q source
    echo served > source/file
    git -C source add .
    git -C source commit -qm initial
    git clone -q --bare source www/repo.git
    git -C www/repo.git update-server-info`);
  await guest.spawn(["httpd", "-f", "-p", "127.0.0.1:8080", "-h", "/tmp/www"]);
  await guest.listening(8080);
  assert.equal(
    await guest.sh(`git clone -q http://127.0.0.1:8080/repo.git cloned
      test "$(git -C cloned rev-parse HEAD)" = "$(git -C source rev-parse HEAD)"
      cat cloned/file`),
    "served\n",
  );

  // This server takes the query for a part of the name.
  await guest.sh("cd www/repo.git/info && cp refs 'refs?service=git-upload-pack'");
  const server = await serve_https(guest, "/tmp/www", 8443);
  const clone = ["git", "clone", "-q", "https://127.0.0.1:8443/repo.git", "/tmp/secure"];
  const refused = await guest.run(clone);
  assert.equal(refused.status.code, 128);
  assert.match(new TextDecoder().decode(refused.stderr), /certificate/);
  await server.trust();
  await guest.text(clone);
  assert.equal(await guest.fs.readTextFile("/tmp/secure/file"), "served\n");
  assert.equal(
    await guest.sh(`credential() {
        printf 'protocol=https\\nhost=example.test\\n%s\\n' "$2" | git credential-cache "$1"
      }
      credential store "username=alice
password=secret
"
      credential get
      git credential-cache exit`),
    "capability[]=authtype\nusername=alice\npassword=secret\n",
  );
});
