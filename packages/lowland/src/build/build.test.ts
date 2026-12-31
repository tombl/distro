// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink as make_symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { type Built, type Executor, build as build_with } from "./build.ts";
import { diskStore } from "../node/disk-store.ts";
import { download } from "./platform.ts";
import * as b from "./index.ts";
import { derive } from "./value.ts";
import { encode_index } from "./records.ts";
import { compare_names, decode_tree, encode_tree, type TreeEntry } from "./tree.ts";
import { packTree } from "../erofs/index.ts";

type Listing = Record<string, string>;

/** Every path under a built tree: files as `file <mode> <content>`, others by kind. */
async function list(result: b.BuildResult): Promise<Listing> {
  const listing: Listing = {};
  const walk = async (hash: b.Hash, prefix: string) => {
    const blob = await result.store.get(hash);
    assert.ok(blob, `missing tree ${hash}`);
    for (const entry of decode_tree(new Uint8Array(await blob.arrayBuffer()))) {
      const path = `${prefix}/${entry.name}`;
      if (entry.kind === "dir") {
        listing[path] = `dir ${entry.mode.toString(8)}`;
        await walk(entry.hash, path);
      } else if (entry.kind === "symlink") {
        listing[path] = `-> ${entry.target}`;
      } else {
        listing[path] = `file ${entry.mode.toString(8)} ${await (await result.read(path)).text()}`;
      }
    }
  };
  assert.equal(result.kind, "tree");
  await walk(result.hash!, "");
  return listing;
}

/**
 * Runs a step on the host. argv[0] chooses the output: "file:<text>" is a
 * file, "link:<target>" a symlink, and anything else a tree holding
 * /result with that text, so tests choose whether two steps produce the
 * same output. Records every step it runs.
 */
function fake_executor() {
  const ran: string[] = [];
  const executor: Executor = {
    identity: "test/1",
    async run(step, { store, trees }): Promise<Built> {
      ran.push(step.label ?? step.argv.join(" "));
      const [kind, text = ""] = step.argv[0]!.split(/:(.*)/s);
      if (kind === "link") return { kind: "symlink", target: text, packs: [] };
      const content = new TextEncoder().encode(kind === "file" ? text : step.argv[0]);
      const hash = await store.put(new Blob([content]));
      if (kind === "file")
        return { kind: "file", hash, size: content.length, mode: 0o644, packs: [] };
      const root = await trees.write([
        { name: "result", kind: "file", mode: 0o644, size: content.length, hash },
      ]);
      return { kind: "tree", hash: root, packs: [] };
    },
  };
  return { executor, ran };
}

function setup() {
  const store = b.memoryStore();
  const { executor, ran } = fake_executor();
  return {
    store,
    ran,
    build: (artifact: b.Artifact, jobs?: number) => build_with(artifact, { store, executor, jobs }),
  };
}

test("tree objects have exactly one encoding", () => {
  const hash = "a".repeat(64);
  const entries: TreeEntry[] = [
    { name: "bin", kind: "dir", mode: 0o755, hash },
    { name: "lib", kind: "symlink", mode: 0o777, target: "usr/lib" },
    { name: "é", kind: "file", mode: 0o644, size: 3, hash },
  ];
  const bytes = encode_tree(entries);
  assert.deepEqual(decode_tree(bytes), entries);
  assert.throws(() => encode_tree([entries[1]!, entries[0]!]), /not strictly sorted/);
  const tampered = new Uint8Array(bytes);
  tampered[5] = 0o200; // a mode with type bits
  assert.throws(() => decode_tree(tampered));
  assert.equal(compare_names("a", "é") < 0, true);
});

test("names and symlink targets round-trip without losing Unicode characters", async () => {
  const { build } = setup();
  const name = "\uFEFFtool";
  const target = "\uFEFFbin/tool";
  const link = { name, kind: "symlink", mode: 0o777, target } as const;
  assert.deepEqual(decode_tree(encode_tree([link])), [link]);
  assert.throws(() => encode_tree([{ ...link, name: "\ud800" }]), /invalid tree entry/);
  assert.throws(() => b.symlink("\ud800"), /invalid symlink/);
  assert.throws(() => b.symlink("é".repeat(2048)), /invalid symlink/);
  const image = packTree({ type: "directory", entries: { [name]: { type: "symlink", target } } });
  assert.deepEqual(await list(await build(b.image(b.file(image)))), {
    [`/${name}`]: `-> ${target}`,
  });
  await assert.rejects(build(b.image(b.file(image.slice(0, -1)))), /is cut short/);
});

test("union combines trees where they agree, in any order", async () => {
  const { build } = setup();
  const sh = b.file("busybox", { mode: 0o755 });
  const base = b.tree({
    "/usr/bin/sh": sh,
    "/etc/motd": b.file("hello"),
    "/lib": b.symlink("usr/lib"),
  });
  const top = b.tree({
    "/usr/bin/sh": b.file("busybox", { mode: 0o755 }),
    "/usr/lib/libz.a": b.file("z"),
    "/lib": b.symlink("usr/lib"),
  });
  const expected = {
    "/etc": "dir 755",
    "/etc/motd": "file 644 hello",
    "/lib": "-> usr/lib",
    "/usr": "dir 755",
    "/usr/bin": "dir 755",
    "/usr/bin/sh": "file 755 busybox",
    "/usr/lib": "dir 755",
    "/usr/lib/libz.a": "file 644 z",
  };
  assert.deepEqual(await list(await build(b.union(base, top))), expected);
  // Order, grouping and repetition don't matter, and no trees is the empty tree.
  const hash = (await build(b.union(base, top))).hash;
  const other = b.tree({ "/srv/x": b.file("x") });
  const all = (await build(b.union(base, top, other))).hash;
  assert.equal((await build(b.union(top, base))).hash, hash);
  assert.equal((await build(b.union(top, base, base, top))).hash, hash);
  assert.equal((await build(b.union(other, b.union(top, base)))).hash, all);
  assert.equal((await build(b.union(b.union(base, other), top))).hash, all);
  assert.equal((await build(b.union(base))).hash, (await build(base)).hash);
  assert.deepEqual(await list(await build(b.union())), {});
});

test("union rejects every disagreement, naming the path and where each side came from", async () => {
  const { build } = setup();
  const root = b.tree({ "/bin/sh": b.file("sh") });
  const zlib = (version: string) =>
    b.exec({ root, argv: [`zlib ${version}`], label: `zlib-${version}` });
  const at = (path: string, artifact: b.Artifact) => b.tree({ [path]: artifact });
  const cases: [b.Artifact, b.Artifact, RegExp][] = [
    [at("/a/f", b.file("1")), at("/a/f", b.file("2")), /\/a\/f[^]*1 bytes, sha256/],
    [
      at("/a/f", b.file("1")),
      at("/a/f", b.file("1", { mode: 0o755 })),
      /\/a\/f[^]*mode 0644[^]*mode 0755/,
    ],
    [at("/a/l", b.symlink("x")), at("/a/l", b.symlink("y")), /symlink to "x"[^]*symlink to "y"/],
    [at("/a/f", b.file("1")), at("/a/f/g", b.file("1")), /\/a\/f\n[^]*file[^]*directory/],
    [at("/a", b.symlink("b")), at("/a/f", b.file("1")), /\/a\n[^]*symlink[^]*directory/],
    [
      b.image(
        b.file(
          packTree({
            type: "directory",
            entries: { d: { type: "directory", mode: 0o700, entries: {} } },
          }),
        ),
      ),
      at("/d/f", b.file("1")),
      /\/d\n[^]*directory, mode 0700[^]*directory, mode 0755/,
    ],
  ];
  for (const [x, y, message] of cases) {
    await assert.rejects(build(b.union(x, y)), (error: Error) => {
      assert.match(error.message, /^union\(\): conflicting entries at /);
      assert.match(error.message, message);
      assert.match(error.message, /argument 0[^]*argument 1/);
      assert.match(error.message, /Use merge\(\)/);
      return true;
    });
  }

  // Sources are traced through nested unions, trees and selections to the step.
  const nested = b.union(
    b.tree({ "/usr/bin/sh": b.file("sh") }),
    b.union(
      b.tree({ "/etc/a": b.file("a") }),
      b.select(b.tree({ "/pkg": b.tree({ "/usr": zlib("1.3.1") }) }), "/pkg"),
    ),
    b.tree({ "/usr/result": b.file("other") }),
  );
  await assert.rejects(build(nested), (error: Error) => {
    assert.match(error.message, /conflicting entries at \/usr\/result\n/);
    assert.match(error.message, /from zlib-1\.3\.1 \(argument 1\)/);
    assert.match(error.message, /from tree\(\) at \/usr\/result \(argument 2\)/);
    return true;
  });
  await assert.rejects(
    build(b.union(zlib("1.3.1"), zlib("1.3.2"))),
    /from zlib-1\.3\.1 \(argument 0\)[^]*from zlib-1\.3\.2 \(argument 1\)/,
  );
});

test("merge overlays trees in order: later entries replace, directories merge", async () => {
  const { build } = setup();
  const base = b.tree({
    "/usr/bin/sh": b.file("busybox", { mode: 0o755 }),
    "/etc/motd": b.file("old"),
    "/opt/x/y": b.file("y"),
  });
  const top = b.tree({
    "/etc/motd": b.file("new"),
    "/usr/lib/libz.a": b.file("z"),
    "/opt/x": b.file("x"),
  });
  assert.deepEqual(await list(await build(b.merge(base, top))), {
    "/etc": "dir 755",
    "/etc/motd": "file 644 new",
    "/opt": "dir 755",
    "/opt/x": "file 644 x",
    "/usr": "dir 755",
    "/usr/bin": "dir 755",
    "/usr/bin/sh": "file 755 busybox",
    "/usr/lib": "dir 755",
    "/usr/lib/libz.a": "file 644 z",
  });
  assert.equal((await list(await build(b.merge(top, base))))["/etc/motd"], "file 644 old");
  // A directory takes the last mode.
  const private_dir = b.image(
    b.file(
      packTree({
        type: "directory",
        entries: { d: { type: "directory", mode: 0o700, entries: {} } },
      }),
    ),
  );
  assert.equal(
    (await list(await build(b.merge(b.tree({ "/d/f": b.file("f") }), private_dir))))["/d"],
    "dir 700",
  );
  assert.equal(
    (await list(await build(b.merge(private_dir, b.tree({ "/d/f": b.file("f") })))))["/d"],
    "dir 755",
  );

  // A file between two directories ends the run, so grouping matters.
  const a = b.tree({ "/x/a": b.file("a") });
  const file = b.tree({ "/x": b.file("x") });
  const c = b.tree({ "/x/c": b.file("c") });
  assert.deepEqual(Object.keys(await list(await build(b.merge(a, file, c)))), ["/x", "/x/c"]);
  assert.deepEqual(Object.keys(await list(await build(b.merge(a, b.merge(file, c))))), [
    "/x",
    "/x/a",
    "/x/c",
  ]);
  assert.deepEqual(await list(await build(b.merge())), {});

  // The same inputs through union and merge are separate operations.
  const left = b.tree({ "/f": b.file("1") });
  const right = b.tree({ "/f": b.file("2") });
  assert.equal((await list(await build(b.merge(left, right))))["/f"], "file 644 2");
  await assert.rejects(
    build(b.tree({ "/m": b.merge(left, right), "/u": b.union(left, right) })),
    /union\(\): conflicting entries at \/f/,
  );
  const both = await list(
    await build(
      b.tree({ "/m": b.merge(left, right), "/n": b.merge(right, left), "/u": b.union(left, left) }),
    ),
  );
  assert.deepEqual(
    [both["/m/f"], both["/n/f"], both["/u/f"]],
    ["file 644 2", "file 644 1", "file 644 1"],
  );
});

test("tree placements add to a placed tree but never silently replace its entries", async () => {
  const { build } = setup();
  const base = b.tree({
    "/usr/bin/sh": b.file("busybox", { mode: 0o755 }),
    "/etc/motd": b.file("old"),
  });
  const nested = await list(
    await build(
      b.tree({
        "/": base,
        "/usr/bin": b.tree({ "/cc": b.file("clang") }),
        "/usr/bin/link": b.symlink("cc"),
      }),
    ),
  );
  assert.equal(nested["/usr/bin/sh"], "file 755 busybox");
  assert.equal(nested["/usr/bin/cc"], "file 644 clang");
  assert.equal(nested["/usr/bin/link"], "-> cc");
  // Repeating what is there already is fine.
  const same = await build(
    b.tree({
      "/": base,
      "/etc/motd": b.file("old"),
      "/usr": b.tree({ "/bin/sh": b.file("busybox", { mode: 0o755 }) }),
    }),
  );
  assert.equal(same.hash, (await build(base)).hash);

  // Replacing an entry, from a placement or a placed tree, is an error.
  for (const replacing of [
    b.tree({ "/": base, "/etc/motd": b.file("new") }),
    b.tree({ "/": base, "/etc": b.tree({ "/motd": b.file("new") }) }),
    b.tree({ "/etc": base, "/etc/etc/motd": b.file("new") }),
  ]) {
    await assert.rejects(build(replacing), (error: Error) => {
      assert.match(error.message, /^tree\(\): conflicting entries at \/(etc\/)?etc\/motd\n/);
      assert.match(
        error.message,
        /3 bytes[^]*tree\(\) entry \/[^]*3 bytes[^]*tree\(\) entry \/etc/,
      );
      return true;
    });
  }
  await assert.rejects(
    build(b.tree({ "/": base, "/usr/bin/sh/x": b.file("x") })),
    (error: Error) => {
      assert.match(
        error.message,
        /conflicting entries at \/usr\/bin\/sh\n[^]*file, mode 0755[^]*directory[^]*holding tree\(\) entry \/usr\/bin\/sh\/x/,
      );
      return true;
    },
  );
  // merge() is the deliberate way to replace.
  assert.equal(
    (await list(await build(b.merge(base, b.tree({ "/etc/motd": b.file("new") })))))["/etc/motd"],
    "file 644 new",
  );

  // Implicit parent directories keep the mode of a directory already there.
  const private_dir = b.image(
    b.file(
      packTree({
        type: "directory",
        entries: { d: { type: "directory", mode: 0o700, entries: {} } },
      }),
    ),
  );
  const kept = await list(
    await build(b.tree({ "/": private_dir, "/d/f": b.file("f"), "/d/e": b.tree({}) })),
  );
  assert.deepEqual(kept, { "/d": "dir 700", "/d/e": "dir 755", "/d/f": "file 644 f" });
});

test("select is the entry at a path, sharing the step that made it", async () => {
  const { build, ran } = setup();
  const root = b.tree({ "/bin/sh": b.file("sh") });
  const step = b.exec({ root, argv: ["split"], label: "split" });
  const outputs = b.tree({
    "/out": step,
    "/dev": b.tree({ "/include/z.h": b.file("h"), "/bin/tool": b.file("t", { mode: 0o750 }) }),
    "/link": b.symlink("out"),
  });
  const result = await build(outputs);
  const out = await build(b.select(outputs, "/out"));
  assert.equal(out.kind, "tree");
  assert.deepEqual(await list(out), { "/result": "file 644 split" });
  assert.equal(out.hash, (await build(step)).hash);
  const dev = await list(await build(b.select(outputs, "//dev/")));
  assert.deepEqual(dev, {
    "/bin": "dir 755",
    "/bin/tool": "file 750 t",
    "/include": "dir 755",
    "/include/z.h": "file 644 h",
  });
  // A file keeps its mode, a symlink isn't followed, and / is the tree itself.
  const tool = await build(b.select(outputs, "/dev/bin/tool"));
  assert.deepEqual(
    [tool.kind, tool.built.kind === "file" && tool.built.mode, await (await tool.read()).text()],
    ["file", 0o750, "t"],
  );
  assert.equal(
    (await list(await build(b.tree({ "/usr/bin/tool": b.select(outputs, "/dev/bin/tool") }))))[
      "/usr/bin/tool"
    ],
    "file 750 t",
  );
  const link = await build(b.select(outputs, "/link"));
  assert.deepEqual([link.kind, link.target], ["symlink", "out"]);
  assert.equal((await build(b.select(outputs, "/"))).hash, result.hash);
  assert.deepEqual(ran, ["split"]);

  await assert.rejects(
    build(b.select(step, "/missing")),
    /^Error: select\(\): split has no \/missing; \/ has result$/,
  );
  await assert.rejects(
    build(b.select(outputs, "/dev/include/zz.h")),
    /has no \/dev\/include\/zz\.h; \/dev\/include has z\.h/,
  );
  await assert.rejects(
    build(b.select(outputs, "/link/result")),
    /\/link in .* is a symlink, and select\(\) doesn't follow symlinks/,
  );
  await assert.rejects(
    build(b.select(outputs, "/dev/include/z.h/x")),
    /\/dev\/include\/z\.h in .* is a file, so it has no/,
  );
  await assert.rejects(build(b.select(b.file("x"), "/a")), /\/ in the tree is a file/);
  assert.throws(() => b.select(outputs, "dev"), /absolute/);
  assert.throws(() => b.select(outputs, "/dev/../out"), /cannot contain/);
});

test("repeated subtrees combine once, without flattening the graph", async () => {
  const { build } = setup();
  // Each level holds the last one twice: 2^40 paths, but 40 distinct trees.
  const deep = (leaf: string, mode?: number) => {
    let tree = b.tree({ [`/${leaf}`]: b.file(leaf, { mode }) });
    for (let i = 0; i < 40; i++) tree = b.tree({ "/a": tree, "/b": tree });
    return tree;
  };
  const x = deep("x");
  const y = deep("y");
  for (const combine of [b.union, b.merge]) {
    const started = performance.now();
    const result = await build(combine(x, y));
    const at: string[] = [];
    for (let i = 0; i < 40; i++) at.push(i % 2 ? "a" : "b");
    assert.equal(await (await result.read(`/${at.join("/")}/x`)).text(), "x");
    assert.equal(await (await result.read(`/${at.join("/")}/y`)).text(), "y");
    assert.ok(performance.now() - started < 5_000);
  }
  // A conflict deep in a shared subtree is reported at one concrete path.
  await assert.rejects(
    build(b.union(deep("x"), deep("x", 0o755))),
    /conflicting entries at (\/[ab]){40}\/x\n/,
  );

  // A diamond of unions: each level unions the last with itself and a sibling.
  let diamond = b.tree({ "/base": b.file("base") });
  for (let i = 0; i < 40; i++) diamond = b.union(diamond, diamond, b.tree({ [`/x${i}`]: diamond }));
  const listing = await build(diamond);
  assert.equal(await (await listing.read("/x39/x38/x0/base")).text(), "base");
});

test("kinds are checked where an artifact is used", async () => {
  const { build } = setup();
  const notes = b.file("notes");
  await assert.rejects(
    build(b.union(b.tree({}), notes)),
    /union\(\) argument 1 is a file, not a tree/,
  );
  await assert.rejects(
    build(b.exec({ root: notes, argv: ["x"], label: "demo" })),
    /the root of demo is a file/,
  );
  await assert.rejects(build(b.tree({ "/": notes })), /the artifact at \/ is a file/);
  await assert.rejects(
    build(b.tree({ "/a": notes, "/a/b": b.file("x") })),
    /\/a is a file, but \/a\/b is inside it/,
  );
  await assert.rejects(build(b.image(b.tree({}))), /image\(\)'s argument is a tree/);
  assert.throws(() => b.tree({ "/a": notes, "//a/": notes }), /duplicate path/);
});

test("invalid job counts fail before scheduling any steps", async () => {
  const { build, ran } = setup();
  const step = b.exec({ root: b.tree({}), argv: ["run"] });
  for (const jobs of [0, -1, 1.5, NaN]) await assert.rejects(build(step, jobs), /jobs/);
  assert.deepEqual(ran, []);
});

test("an exec runs once, and not again once its output is stored", async () => {
  const { build, ran } = setup();
  const root = b.tree({ "/bin/sh": b.file("sh") });
  const step = () => b.exec({ root, argv: ["hello"], label: "hello" });
  const x = await build(b.union(step(), step()));
  assert.deepEqual(ran, ["hello"]);
  assert.equal((await build(step())).hash, x.hash);
  assert.deepEqual(ran, ["hello"]);
});

test("exec identity includes the observable root, command, environment and cwd", async () => {
  const { build, ran } = setup();
  const root = b.tree({ "/x": b.file("x") });
  const options = { root, argv: ["run"], env: { A: "1", B: "2" } };
  await build(b.exec({ ...options, label: "initial" }));
  await build(b.exec({ ...options, label: "renamed", env: { B: "2", A: "1" } }));
  assert.deepEqual(ran, ["initial"]);
  await build(
    b.exec({ ...options, label: "mode", root: b.tree({ "/x": b.file("x", { mode: 0o755 }) }) }),
  );
  await build(b.exec({ ...options, label: "command", argv: ["run", "again"] }));
  await build(b.exec({ ...options, label: "environment", env: { ...options.env, B: "3" } }));
  await build(b.exec({ ...options, label: "cwd", cwd: "/tmp" }));
  assert.deepEqual(ran, ["initial", "mode", "command", "environment", "cwd"]);
});

test("an exec can leave a file or a symlink at /out, cached like a tree", async () => {
  const { build, ran } = setup();
  const root = b.tree({ "/bin/sh": b.file("sh") });
  const tarball = b.exec({ root, argv: ["file:archive bytes"] });
  const link = b.exec({ root, argv: ["link:../lib"] });
  for (let i = 0; i < 2; i++) {
    const file = await build(tarball);
    assert.equal(file.kind, "file");
    assert.equal(await (await file.read()).text(), "archive bytes");
    const symlink = await build(link);
    assert.deepEqual([symlink.kind, symlink.target], ["symlink", "../lib"]);
  }
  assert.equal(ran.length, 2);
  const placed = await list(await build(b.tree({ "/dist/app.tar": tarball, "/lib64": link })));
  assert.equal(placed["/dist/app.tar"], "file 644 archive bytes");
  assert.equal(placed["/lib64"], "-> ../lib");
});

test("a dependency that rebuilds to the same files leaves its dependents cached", async () => {
  const { build, ran } = setup();
  const root = b.tree({ "/bin/sh": b.file("sh") });
  // argv[0] is the output; argv[1] is a comment that changes the step's key.
  const dep = (comment: string) =>
    b.exec({ root, argv: ["libz", comment], label: `zlib ${comment}` });
  const app = (comment: string) =>
    b.exec({ root: b.union(root, dep(comment)), argv: ["app"], label: "app" });
  await build(app("v1"));
  await build(app("v2"));
  assert.deepEqual(ran, ["zlib v1", "app", "zlib v2"]);
});

test("a host path is a file, a symlink or a tree, with modes normalized", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lowland-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, "src", "sub"), { recursive: true, mode: 0o700 });
  await writeFile(join(dir, "src", "main.c"), "int main;", { mode: 0o600 });
  await writeFile(join(dir, "src", "sub", "run.sh"), "#!/bin/sh", { mode: 0o750 });
  await make_symlink("main.c", join(dir, "src", "link"));
  const { build } = setup();
  const url = pathToFileURL(join(dir, "src"));
  assert.deepEqual(await list(await build(b.tree({ "/build": b.host(url) }))), {
    "/build": "dir 755",
    "/build/link": "-> main.c",
    "/build/main.c": "file 644 int main;",
    "/build/sub": "dir 755",
    "/build/sub/run.sh": "file 755 #!/bin/sh",
  });
  const file = await build(b.host(pathToFileURL(join(dir, "src", "sub", "run.sh"))));
  assert.equal(file.kind, "file");
  assert.equal(await (await file.read()).text(), "#!/bin/sh");
  const link = await build(b.host(pathToFileURL(join(dir, "src", "link"))));
  assert.deepEqual([link.kind, link.target], ["symlink", "main.c"]);
});

test("host reads a recipe asset over fetch without Node file APIs", async () => {
  const result = await b.build(b.host(new URL("data:text/plain,fix")), { store: b.memoryStore() });
  assert.equal(await (await result.read()).text(), "fix");
});

test("file() copies its bytes", async () => {
  const { build } = setup();
  for (const bytes of [new TextEncoder().encode("one"), Buffer.from("one")]) {
    const artifact = b.file(bytes);
    bytes.set(new TextEncoder().encode("two"));
    assert.equal(await (await (await build(artifact)).read()).text(), "one");
  }
});

test("an image is a tree whose files are read from the image in place", async () => {
  const { store, build } = setup();
  const files = { "hello.txt": "hello", "bin/tool": "#!/bin/sh\necho tool\n".repeat(500) };
  const bytes = new Uint8Array(
    await packTree({
      type: "directory",
      entries: {
        "hello.txt": {
          type: "file",
          mode: 0o644,
          data: new TextEncoder().encode(files["hello.txt"]),
        },
        bin: {
          type: "directory",
          entries: {
            tool: { type: "file", mode: 0o755, data: new TextEncoder().encode(files["bin/tool"]) },
          },
        },
        lib: { type: "symlink", target: "usr/lib" },
      },
    }).arrayBuffer(),
  );
  const seed = b.image(b.file(bytes));
  const listing = await list(await build(seed));
  // Its files' bytes stay in the image: nothing loose but the image itself.
  assert.equal(await store.get(sha256(files["bin/tool"])), undefined);
  assert.deepEqual(Object.keys(listing), ["/bin", "/bin/tool", "/hello.txt", "/lib"]);
  assert.equal(listing["/bin/tool"], `file 755 ${files["bin/tool"]}`);
  assert.equal(listing["/lib"], "-> usr/lib");
  // The same files from anywhere else are the same tree.
  const same = b.tree({
    "/hello.txt": b.file(files["hello.txt"]),
    "/bin/tool": b.file(files["bin/tool"], { mode: 0o755 }),
    "/lib": b.symlink("usr/lib"),
  });
  const result = await build(seed);
  assert.equal(result.hash, (await build(same)).hash);
  assert.equal(await (await result.read("/bin/tool")).text(), files["bin/tool"]);
});

function sha256(text: string): string {
  const { createHash } = process.getBuiltinModule("node:crypto");
  return createHash("sha256").update(text).digest("hex");
}

test("a composed root can be reopened by hash in a fresh disk store handle", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lowland-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const image = packTree({
    type: "directory",
    entries: { a: { type: "file", data: new Uint8Array([97]) } },
  });
  const root = b.union(b.image(b.file(image)), b.tree({ "/b": b.file("b") }));
  const { hash } = await b.build(root, { store: diskStore(dir) });
  const store = diskStore(dir);
  const opened = await b.build(b.prebuilt(hash!), { store });
  assert.deepEqual(await list(opened), { "/a": "file 644 a", "/b": "file 644 b" });
  await assert.rejects(store.put(new Blob(["wrong"]), sha256("b")), /expected an object/);
});

test("an index pointing to the wrong bytes of the right length fails on read", async () => {
  const store = b.memoryStore();
  const hash = sha256("a");
  const pack = await store.put(new Blob(["ab"]));
  const index = await store.put(new Blob([encode_index(new Map([[hash, [[1, 1]]]]))]));
  const executor: Executor = {
    identity: "bad-index/1",
    async run() {
      return { kind: "file", hash, mode: 0o644, size: 1, packs: [{ pack, index }] };
    },
  };
  const result = await build_with(b.exec({ root: b.union(), argv: ["out"] }), { store, executor });
  await assert.rejects(result.read(), /incorrect bytes/);
});

test("an overlay copies objects on demand, keeping remote refs out of an incomplete local cache", async () => {
  const remote = b.memoryStore();
  const { executor, ran } = fake_executor();
  const step = b.exec({ root: b.tree({ "/x": b.file("x") }), argv: ["out"] });
  const built = await build_with(step, { store: remote, executor });
  const local = b.memoryStore();
  const overlay = b.overlayStore(local, { ...remote, writable: false });
  const again = await build_with(step, { store: overlay, executor });
  assert.equal(again.hash, built.hash);
  assert.equal(ran.length, 1);
  assert.equal(await local.get(built.hash!), undefined);
  assert.deepEqual(await list(again), { "/result": "file 644 out" });
  assert.ok(await local.get(built.hash!));

  const partial = b.memoryStore();
  await build_with(step, { store: b.overlayStore(partial, remote), executor });
  const offline = await build_with(step, { store: partial, executor });
  assert.equal(ran.length, 2);
  assert.deepEqual(await list(offline), { "/result": "file 644 out" });
});

test("derive() is what it makes from a built file's text", async () => {
  const { build, ran } = setup();
  const list_of = (names: string) => b.exec({ root: b.tree({}), argv: [`file:${names}`] });
  let made = 0;
  const each = (names: string) =>
    derive(list_of(names), (text) => {
      made++;
      return b.tree(
        Object.fromEntries(
          text.split(" ").map((name) => [`/${name}`, b.exec({ root: b.tree({}), argv: [name] })]),
        ),
      );
    });
  const both = each("one two");
  // Two uses in one build share what it makes.
  const result = await build(b.tree({ "/a": both, "/b": both }));
  assert.deepEqual(
    Object.keys(await list(result)).filter((path) => /result/.test(path)),
    ["/a/one/result", "/a/two/result", "/b/one/result", "/b/two/result"],
  );
  assert.equal(made, 1);
  assert.deepEqual(ran.sort(), ["file:one two", "one", "two"]);

  // A step on it is the same step as one on what it makes.
  const step = (tool: b.Artifact) => b.exec({ root: b.tree({ "/tool": tool }), argv: ["step"] });
  await build(step(each("one two")));
  const one = (name: string) => b.exec({ root: b.tree({}), argv: [name] });
  await build(step(b.tree({ "/one": one("one"), "/two": one("two") })));
  assert.deepEqual(ran.splice(0), ["file:one two", "one", "two", "step"]);

  await assert.rejects(
    async () => build(derive(b.tree({}), () => b.tree({}))),
    /derive\(\)'s file is a tree, not a file/,
  );
});

test("a fetch is identified by its hash and taken from the store first", async (t) => {
  const { store, build } = setup();
  const bytes = new TextEncoder().encode("archive");
  const hash = await store.put(new Blob([bytes]));
  const fetched = t.mock.method(globalThis, "fetch", async () => new Response("wrong"));
  const result = await build(b.fetch("https://example.invalid/a.tar", b.integrity(hash)));
  assert.deepEqual([result.kind, result.hash], ["file", hash]);
  assert.equal(fetched.mock.callCount(), 0);
});

test("a fetch downloads from servers that refuse requests from web pages", async (t) => {
  const requests: unknown[] = [];
  const server = createServer((request, response) => {
    const mode = request.headers["sec-fetch-mode"];
    requests.push([request.url, mode]);
    if (request.url === "/moved") response.writeHead(302, { location: "/plain" }).end();
    else if (request.url === "/gitlab" && mode === "cors") response.writeHead(406).end();
    else response.end("bytes");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const integrity = b.integrity(createHash("sha256").update("bytes").digest("hex"));
  for (const path of ["/gitlab", "/moved"]) {
    const result = await b.build(b.fetch(`http://127.0.0.1:${port}${path}`, integrity), {
      store: b.memoryStore(),
    });
    assert.equal(await (await result.read()).text(), "bytes");
  }
  assert.deepEqual(requests, [
    ["/gitlab", "cors"],
    ["/gitlab", "same-origin"],
    ["/moved", "cors"],
    ["/plain", "cors"],
  ]);
});

test("a download that breaks is tried again, and one that keeps failing says why", async (t) => {
  const requests: Record<string, number> = {};
  const server = createServer((request, response) => {
    const path = request.url!;
    const attempt = (requests[path] = (requests[path] ?? 0) + 1);
    if (path === "/missing") response.writeHead(404).end();
    else if (path === "/broken" || (path === "/cut" && attempt === 1)) {
      response.writeHead(200, { "content-length": "5" });
      response.write("by", () => response.destroy());
    } else if (path === "/busy" && attempt === 1) response.writeHead(503).end();
    else if (path === "/refused" || (path === "/refused-once" && attempt === 1))
      response.writeHead(403).end();
    else response.end("bytes");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const integrity = b.integrity(createHash("sha256").update("bytes").digest("hex"));
  const get = (path: string) =>
    b.build(b.fetch(`http://127.0.0.1:${port}${path}`, integrity), { store: b.memoryStore() });
  await Promise.all([
    get("/cut"),
    get("/busy"),
    get("/refused-once"),
    assert.rejects(get("/refused"), /GET http.*\/refused: 403 Forbidden/),
    assert.rejects(get("/missing"), /GET http.*\/missing: 404 Not Found/),
    assert.rejects(get("/broken"), /GET http.*\/broken: other side closed/),
  ]);
  assert.deepEqual(requests, {
    "/cut": 2,
    "/busy": 2,
    "/refused-once": 2,
    "/refused": 3,
    "/missing": 1,
    "/broken": 3,
  });
});

test("a server that limits requests gets longer to recover, unless the build is cancelled", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const url = new URL("https://example.invalid/limited");
  let requests = 0;
  const limited = async () => {
    requests++;
    return new Response("", { status: 429, statusText: "Too Many Requests" });
  };
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const failed = assert.rejects(download(url, undefined, limited), /429 Too Many Requests/);
  for (const [i, delay] of [15_000, 30_000, 60_000].entries()) {
    await settled();
    t.mock.timers.tick(delay - 1);
    await settled();
    assert.equal(requests, i + 1);
    t.mock.timers.tick(1);
  }
  await failed;
  assert.equal(requests, 4);

  const controller = new AbortController();
  const cancelled = assert.rejects(download(url, controller.signal, limited), /enough/);
  await settled();
  controller.abort(new Error("enough"));
  await cancelled;
  assert.equal(requests, 5);
});

test("builds running at once share a download, even if the one that started it stops", async (t) => {
  let requests = 0;
  let answer = () => {};
  const requested = Promise.withResolvers<void>();
  const server = createServer((_, response) => {
    requests++;
    if (requests > 1) return void response.end("bytes");
    answer = () => response.end("bytes");
    requested.resolve();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const integrity = b.integrity(createHash("sha256").update("bytes").digest("hex"));
  const get = (signal?: AbortSignal) =>
    b.build(b.fetch(`http://127.0.0.1:${port}/`, integrity), { store: b.memoryStore(), signal });

  const builds = [get(), get(), get()];
  await requested.promise;
  await sleep(50); // Time for the others to ask as well.
  answer();
  for (const { hash } of await Promise.all(builds)) assert.equal(b.integrity(hash!), integrity);
  assert.equal(requests, 1);

  requests = 0;
  const controller = new AbortController();
  const stopped = assert.rejects(get(controller.signal), /stop/);
  while (!requests) await sleep(1);
  const other = get();
  await sleep(50);
  controller.abort(new Error("stop"));
  await stopped;
  assert.equal(b.integrity((await other).hash!), integrity);
  assert.equal(requests, 2);
});

test("a remote exec hit needs the seed's tree hash but never downloads its pack", async () => {
  const remote = b.memoryStore();
  const hash = await remote.put(packTree({ type: "directory", entries: {} }));
  const root = b.image(b.fetch("https://example.invalid/seed", b.integrity(hash)));
  const step = b.exec({ root, argv: ["build"] });
  const { executor } = fake_executor();
  const expected = await build_with(step, { store: remote, executor });
  const store = b.overlayStore(b.memoryStore(), {
    ...remote,
    writable: false,
    get(id) {
      assert.notEqual(id, hash, "downloaded seed");
      return remote.get(id);
    },
  });
  assert.equal((await b.build(step, { store, executor })).hash, expected.hash);
});

test("checking a large cached graph is fast", async () => {
  const { build, ran } = setup();
  const root = b.tree({ "/bin/sh": b.file("sh") });
  // A chain of 2,000 steps and a wide layer of 10,000 on top of it.
  let chain = b.exec({ root, argv: ["c0"] });
  for (let i = 1; i < 2000; i++) chain = b.exec({ root: b.union(root, chain), argv: [`c${i}`] });
  const top = b.tree(
    Object.fromEntries(
      Array.from({ length: 10_000 }, (_, i) => [
        `/w${i}`,
        b.exec({ root: b.union(root, chain), argv: [`w${i}`] }),
      ]),
    ),
  );
  await build(top, 64);
  assert.equal(ran.length, 12_000);
  const started = performance.now();
  await build(top, 64);
  const ms = performance.now() - started;
  assert.equal(ran.length, 12_000);
  process.stderr.write(`# no-op check of 12,000 cached steps: ${ms.toFixed(0)} ms\n`);
  // Generous, so a loaded host doesn't flake; the figure is the point.
  assert.ok(ms < 10_000, `no-op took ${ms} ms`);
});
