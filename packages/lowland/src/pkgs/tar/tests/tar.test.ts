// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { type BuildOptions, file, merge, tree } from "../../../build/index.ts";
import { tar } from "../../index.ts";

const FILES = `src/
src/dir/
src/dir/three.txt
src/dir/two.txt
src/one.txt
`;

/** A machine with files to archive in /tmp/src. */
async function setup(t: test.TestContext, options: BuildOptions) {
  const users = tree({
    "/etc/passwd": file("root:x:0:0:root:/root:/bin/sh\n"),
    "/etc/group": file("root:x:0:\n"),
  });
  const guest = await boot(t, merge(tar(), users), options);
  await guest.sh(`mkdir -p src/dir
echo hello >src/one.txt
echo world >src/dir/two.txt
echo third >src/dir/three.txt`);
  const script = (path: string, text: string) =>
    guest.fs.writeTextFile(path, `#!/bin/sh\n${text}`, { mode: 0o755 });
  const fails = async (command: string) =>
    assert.equal((await guest.run(["sh", "-c", command], { cwd: "/tmp" })).status.code, 2);
  return Object.assign(guest, { script, fails });
}

test("tar stores and extracts files, with every compressor it depends on", async (t) => {
  const { options } = await fixture(t);
  const guest = await setup(t, options);
  assert.match(await guest.text(["tar", "--version"]), /^tar \(GNU tar\) 1\.35\n/);

  for (const [flag, decode] of [
    ["", "cat"],
    ["-z", "gzip -dc"],
    ["-j", "bzip2 -dc"],
    ["-J", "xz -dc"],
    ["--zstd", "zstd -dc"],
  ])
    await t.test(`${flag || "plain"}`, async () => {
      await guest.sh(`rm -rf out archive; mkdir out; tar ${flag} -cf archive src`);
      assert.equal(await guest.sh(`${decode} <archive | tar tf - | sort`), FILES);
      // Extracting recognises the compression by itself.
      await guest.sh("tar -xf archive -C out; diff -r src out/src");
    });

  await t.test("through pipes and FIFOs", async () => {
    assert.equal(await guest.sh("tar -zcf - src | tar -ztf - | sort"), FILES);
    await guest.sh(`mkfifo fifo
gzip -dc <fifo >plain.tar & tar -zcf fifo src; wait $!`);
    assert.equal(await guest.sh("tar tf plain.tar | sort"), FILES);
    assert.equal(await guest.sh("gzip -c plain.tar >fifo & tar -ztf fifo | sort"), FILES);
  });
});

test("tar notices when a compressor fails", async (t) => {
  const { options } = await fixture(t);
  const guest = await setup(t, options);
  await guest.fails("mkfifo fifo; cat fifo >/dev/null & tar -I 'exit 17' -cf fifo src");
  await guest.fails("cat fifo >/dev/null & tar -I 'kill -TERM $$' -cf fifo src");

  // One block to a record, or tar stops reading at the end marker and expects
  // the decompressor to fail.
  await guest.sh("tar -b 1 -cf plain.tar src");
  for (const how of ["exit 19", "kill -TERM $$"]) {
    await guest.script("/tmp/decompress", `cat\necho reached >reached\n${how}\n`);
    await guest.fails("rm -f reached; tar -I ./decompress -tf - <plain.tar >list");
    assert.equal(await guest.sh("cat reached; sort list"), `reached\n${FILES}`);
  }
});

test("tar runs commands for files, checkpoints and volumes", async (t) => {
  const { options } = await fixture(t);
  const guest = await setup(t, options);
  await guest.sh("tar cf plain.tar src");

  await t.test("each command has only its own variables", async () => {
    await guest.script("/tmp/file", 'echo "$TAR_FILENAME $TAR_FILETYPE $(cat)" >file.out\n');
    await guest.script(
      "/tmp/checkpoint",
      'echo "${TAR_FILENAME-unset} $TAR_CHECKPOINT" >point.out\n',
    );
    await guest.sh(`tar xf plain.tar src/one.txt --to-command=./file \\
  --checkpoint=1 --checkpoint-action=exec=./checkpoint`);
    assert.match(await guest.sh("cat file.out point.out"), /^src\/one\.txt f hello\nunset \d+\n$/);
    await guest.fails("tar xf plain.tar src/one.txt --to-command='exit 23'");
  });

  await t.test("a script names the next volume", async () => {
    await guest.script("/tmp/next", 'echo "volume-$TAR_VOLUME.tar" >&$TAR_FD\n');
    await guest.sh(`seq 8000 >large
tar -cM -L 10 -f volume-1.tar -F ./next large
mkdir out
tar -xM -f volume-1.tar -F ./next -C out
cmp large out/large
test -f volume-4.tar`);
  });

  await t.test("the prompt for a volume can start a shell", async () => {
    await guest.script("/tmp/shell", "echo started >shell.out\n");
    const names = Array.from({ length: 8 }, (_, i) => `n shell-${i + 2}.tar\n`).join("");
    await guest.fs.writeTextFile("/tmp/replies", `!\n${names}`);
    await guest.sh("SHELL=./shell tar -cM -L 10 -f shell-1.tar large <replies >/dev/null");
    assert.equal(await guest.sh("cat shell.out"), "started\n");
    await guest.fs.stat("/tmp/shell-4.tar");
  });
});

test("tar reads and writes archives on another host", async (t) => {
  const { options } = await fixture(t);
  const guest = await setup(t, options);
  await guest.script("/tmp/rsh", 'echo "$1 $2 $3" >>rsh.out\nexec /usr/libexec/rmt\n');
  await guest.sh(`mkdir out
tar --rsh-command=/tmp/rsh -zcf someone@127.0.0.1:/tmp/remote.tar.gz src
tar --rsh-command=/tmp/rsh -zxf someone@127.0.0.1:/tmp/remote.tar.gz -C out
diff -r src out/src`);
  assert.equal(await guest.sh("cat rsh.out"), "127.0.0.1 -l someone\n127.0.0.1 -l someone\n");
});
