// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { memory_storage } from "../../../../test/storage.ts";
import { exec, host, merge, tree } from "../../../build/index.ts";
import { blockDevice } from "../../../machine/index.ts";
import { busybox, e2fsprogs, lib, lmdb } from "../../index.ts";
import databases from "./databases.json" with { type: "json" };

const program = (source: URL) =>
  exec({
    label: "lmdb-test",
    root: merge(lib.seed, lmdb().dev, tree({ "/test.c": host(source) })),
    env: lib.BUILD_ENV,
    argv: ["cc", "-Wall", "-Wextra", "-Werror", "-o", "/out", "/test.c", "-llmdb"],
  });
const with_store = tree({
  "/": lib.install(busybox(), lmdb()),
  "/usr/bin/store": program(new URL("./store.c", import.meta.url)),
});
const with_large = tree({
  "/": lib.install(busybox(), e2fsprogs(), lmdb()),
  "/usr/bin/large": program(new URL("./large.c", import.meta.url)),
});

const decoder = new TextDecoder();

test("the tools load, copy and dump a database", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), lmdb()), options);
  assert.equal(
    await guest.sh(`
      cd /tmp
      mkdir db copy
      seq 10001 13000 | awk '{ print "key " $1; print "value " $1 * 2 }' >records
      mdb_load -T -f records db
      printf 'colour\\nblue\\n' | mdb_load -T -s other db
      mdb_stat -s other db | grep Entries
      mdb_drop -d -s other db
      mdb_stat db | grep Entries
      mdb_copy -c db copy
      mdb_dump -p copy | sed '1,/HEADER=END/d; /DATA=END/d; s/^ //' | cmp - records
      test "$(wc -c <copy/data.mdb)" -lt "$(wc -c <db/data.mdb)" && echo smaller`),
    "  Entries: 1\n  Entries: 3000\nsmaller\n",
  );
});

test("a reader keeps its snapshot while others write", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, with_store, options);
  assert.equal(
    await guest.sh("mkdir /tmp/db; store fill /tmp/db; mdb_stat -s records /tmp/db | grep Entries"),
    "20000 records, 5 times\n  Entries: 20000\n",
  );
});

test("only one process at a time can open a database", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, with_store, options);
  await guest.sh("mkdir /tmp/db; printf 'a\\nb\\n' | mdb_load -T /tmp/db");
  const holder = await guest.spawn(["store", "hold", "/tmp/db"]);
  const output = holder.stdout.getReader();
  assert.equal(decoder.decode((await output.read()).value), "open\n");

  const { status, stderr } = await guest.run(["mdb_dump", "/tmp/db"]);
  assert.equal(status.code, 1);
  assert.match(decoder.decode(stderr), /MDB_ENV_BUSY: Environment is in use by another process/);

  await holder.stdin.close();
  assert.equal((await holder.status).code, 0);
  assert.match(await guest.text(["mdb_dump", "-p", "/tmp/db"]), /^ a\n b\n/m);
});

test("a transaction can read far more than a cursor needs", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, with_large, options);
  assert.equal(await guest.sh("mkdir /tmp/db; large lookups /tmp/db"), "40000 records\n");
});

test("values stay valid until their transaction ends", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, with_large, options);
  assert.equal(
    await guest.sh("mkdir /tmp/db; large held /tmp/db"),
    "40000 values are unchanged\nthe memory is free again\n",
  );
});

test("a database with many values for each key is dumped, loaded and emptied", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), lmdb()), options);
  assert.equal(
    await guest.sh(`
      cd /tmp
      mkdir db copy
      awk 'BEGIN {
        print "VERSION=3\\nformat=print\\ntype=btree\\nmapsize=268435456\\nmapaddr=0x7f0012345000\\ndupsort=1\\ndb_pagesize=4096\\nHEADER=END"
        for (key = 10001; key <= 11000; key++)
          for (value = 101; value <= 140; value++)
            printf " key %d\\n %d %0200d\\n", key, value, key
        print "DATA=END"
      }' >records
      mdb_load -f records db
      mdb_dump -p db >dump
      sed '1,/HEADER=END/d' records >expected
      sed '1,/HEADER=END/d' dump | cmp - expected
      mdb_load -f dump copy
      mdb_stat copy | grep Entries
      mdb_drop copy
      mdb_stat copy | grep Entries`),
    "  Entries: 40000\n  Entries: 0\n",
  );
});

test("dumps and copies give their memory back", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, with_large, options);
  assert.equal(
    await guest.sh("mkdir /tmp/db; large leaks /tmp/db"),
    "dumps and scans are fine\ncopies are fine\n",
  );
});

test("an incremental dump brings a backup up to date", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), lmdb()), options);
  assert.equal(
    await guest.sh(`
      cd /tmp
      mkdir db backup
      seq 10001 30000 | awk '{ print "key " $1; print "value " $1 }' | mdb_load -T db
      mdb_copy db backup
      last=$(mdb_stat -e db | awk '/Last transaction ID/ { print $4 }')
      seq 15001 15100 | awk '{ print "key " $1; print "changed " $1 }' | mdb_load -T db
      mdb_dump -i "$last" -f changes db
      test "$(wc -c <changes)" -lt "$(($(wc -c <db/data.mdb) / 10))" && echo small
      mdb_load -i backup <changes
      mdb_dump -p db >expected
      mdb_dump -p backup | cmp - expected
      grep -c changed expected`),
    "small\n100\n",
  );

  // The incremental dump API takes a 32-bit transaction ID on Lowland.
  const { status, stderr } = await guest.run(["mdb_dump", "-i", "4294967297", "/tmp/db"]);
  assert.equal(status.code, 1);
  assert.match(decoder.decode(stderr), /invalid txnid/);
});

test("two processes take turns on ext4 without locks", async (t) => {
  const { options } = await fixture(t);
  const disk = memory_storage(new Uint8Array(64 << 20), { writable: true });
  const devices = [blockDevice(disk)];
  const guest = await boot(t, with_large, options, { devices });
  await guest.sh("mke2fs -q -t ext4 /dev/vdb; mkdir /mnt; mount -t ext4 /dev/vdb /mnt");

  const start = async () => {
    const child = await guest.spawn(["large", "turns", "/mnt"]);
    return { child, input: child.stdin.getWriter(), output: child.stdout.getReader() };
  };
  const processes = [await start(), await start()] as const;
  const encoder = new TextEncoder();
  const step = 400;
  for (let turn = 0; turn < 10; turn++) {
    const { input, output } = processes[turn % 3 ? 0 : 1];
    const to = (turn + 1) * step;
    await input.write(encoder.encode(`${turn * step} ${to}\n`));
    assert.equal(decoder.decode((await output.read()).value), `${(to * (to - 1)) / 2}\n`);
  }
  for (const { child, input } of processes) {
    await input.close();
    assert.equal((await child.status).code, 0);
  }

  await guest.sh("umount /mnt; mount -t ext4 /dev/vdb /mnt");
  assert.match(await guest.text(["mdb_stat", "/mnt"]), /Entries: 4000\n/);
});

for (const [machine, database] of Object.entries(databases)) {
  test(`it reads and extends a database from ${machine}`, async (t) => {
    const { options } = await fixture(t);
    const guest = await boot(t, lib.install(busybox(), lmdb()), options);
    await guest.fs.mkdir("/tmp/db");
    await guest.fs.writeFile("/tmp/db/data.mdb", gunzipSync(Buffer.from(database, "base64")));
    await guest.sh("printf 'mars\\nred\\n' | mdb_load -T /tmp/db");
    assert.match(
      await guest.text(["mdb_dump", "-p", "/tmp/db"]),
      /HEADER=END\n earth\n blue\n mars\n red\nDATA=END\n/,
    );
  });
}
