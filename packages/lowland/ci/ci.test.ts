// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { copyFile, cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { Executor } from "../src/build/build.ts";
import { type Artifact, exec, file, httpStore, tree } from "../src/build/index.ts";
import { disk } from "../src/build/materialize.ts";
import { optionalStore } from "../src/cli/cache.ts";
import { packTree } from "../src/erofs/index.ts";
import { diskStore } from "../src/node/disk-store.ts";
import { garbage } from "./gc.ts";
import { type Manifest, buildFor, collection, downloads } from "./packages.ts";

/** An empty published cache, served over HTTP until `broken` has a status to answer with. */
async function published(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lowland-ci-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const remote = join(root, "remote");
  for (const kind of ["objects", "refs", "manifests"])
    await mkdir(join(remote, kind), { recursive: true });
  const broken = { status: 0, path: "" };
  const server = createServer((request, response) => {
    if (broken.status && request.url!.includes(broken.path))
      return void response.writeHead(broken.status).end();
    createReadStream(join(remote, request.url!))
      .on("error", () => response.writeHead(404).end())
      .pipe(response);
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  let runs = 0;
  /** Builds on a fresh machine and, on main, publishes as publish-cache.sh does. */
  const run = async (target: Artifact, commit?: string) => {
    const directory = join(root, `run-${runs++}`);
    const ran: string[] = [];
    const lost: unknown[] = [];
    const cache = optionalStore(httpStore(url), (error) => lost.push(error));
    const built = await buildFor(target, directory, cache, { executor: compiler(ran) });
    if (commit) {
      for (const kind of ["objects", "refs"] as const)
        for (const name of built[kind])
          await copyFile(join(directory, kind, name), join(remote, kind, name));
      const { results, downloads } = built;
      const manifest: Manifest = { commit, results, downloads };
      await writeFile(join(remote, "manifests", `${commit}.json`), JSON.stringify(manifest));
    }
    return { ...built, ran: ran.sort(), lost: lost.length };
  };
  return { remote, url, broken, run };
}

/** Reads all of a step's root, as a machine would, and makes a file named after the step. */
function compiler(ran: string[]): Executor {
  return {
    identity: "fake/1",
    async run(step, { store, trees, ingest }) {
      await disk(step.root, store, trees);
      ran.push(step.label!);
      const data = new TextEncoder().encode(`${step.label} ${step.root.hash}`);
      const entries = { [step.label!]: { type: "file", data, mode: 0o644 } } as const;
      return ingest(packTree({ type: "directory", entries }));
    },
  };
}

/** Two libraries, and an application using one of them. */
function packages({ zlib = "1", lua = "1", app = "1" } = {}): Artifact {
  const step = (label: string, source: string, deps: Record<string, Artifact> = {}) =>
    exec({ label, root: tree({ "/source": file(`${label} ${source}`), ...deps }), argv: ["make"] });
  const z = step("zlib", zlib);
  return tree({ "/zlib": z, "/lua": step("lua", lua), "/app": step("app", app, { "/zlib": z }) });
}

test("a build makes only what main hasn't published, and lists only that", async (t) => {
  const { run } = await published(t);
  const first = await run(packages(), "first");
  assert.deepEqual(first.ran, ["app", "lua", "zlib"]);
  const again = await run(packages());
  assert.deepEqual([again.ran, again.refs, again.objects], [[], [], []]);
  // A step's output is also recorded as an image, which only making it reads.
  assert.equal(Object.keys(again.results).length, 3);
  for (const [key, record] of Object.entries(again.results))
    assert.equal(first.results[key], record);

  // Without a commit nothing is published, as on a pull request.
  for (let i = 0; i < 2; i++) {
    const changed = await run(packages({ zlib: "2" }));
    assert.deepEqual(changed.ran, ["app", "zlib"]);
    assert.ok(changed.objects.length > 0 && changed.objects.length < first.objects.length);
  }
});

test("without the published cache, or part of it, everything still builds", async (t) => {
  const { remote, broken, run } = await published(t);
  await run(packages(), "first");
  for (const path of ["refs", "objects"]) {
    Object.assign(broken, { status: 503, path });
    const { ran, lost } = await run(packages());
    assert.deepEqual([ran, lost], [["app", "lua", "zlib"], 1], path);
  }
  broken.status = 0;
  for (const name of await readdir(join(remote, "objects")))
    await rm(join(remote, "objects", name));
  // Publishing again repairs it.
  assert.deepEqual((await run(packages(), "second")).ran, ["app", "lua", "zlib"]);
  assert.deepEqual((await run(packages())).ran, []);
});

test("cleaning up keeps recent runs and releases, and drops objects one cleanup after their refs", async (t) => {
  const { remote, url, broken, run } = await published(t);
  const day = 24 * 60 * 60 * 1000;
  const now = Date.now();
  const times = new Map<string, number>();
  const list = async (kind: string) =>
    (await readdir(join(remote, kind))).map((name) => ({ name, time: times.get(name) ?? 0 }));
  const clean = async () => {
    const [refs, objects, manifests] = await Promise.all(
      ["refs", "objects", "manifests"].map(list),
    );
    const listing = { refs: refs!, objects: objects!, manifests: manifests! };
    const result = await garbage(url, listing, new Set(["release"]), now);
    for (const kind of ["manifests", "refs", "objects"] as const)
      for (const name of result[kind]) await rm(join(remote, kind, name));
    return result;
  };

  await run(packages({ lua: "release" }), "release");
  times.set("release.json", now - 200 * day);
  await run(packages({ lua: "old" }), "old");
  times.set("old.json", now - 100 * day);
  // Ten newer runs, so age alone decides about the first two.
  await run(packages(), "new-0");
  times.set("new-0.json", now);
  for (let i = 1; i < 10; i++) {
    await cp(join(remote, "manifests/new-0.json"), join(remote, `manifests/new-${i}.json`));
    times.set(`new-${i}.json`, now - i * day);
  }

  const first = await clean();
  assert.deepEqual([first.manifests, first.objects, first.lost], [["old.json"], [], []]);
  assert.equal(first.refs.length, 2, "the old lua, as a step and as an image");
  const second = await clean();
  assert.deepEqual([second.manifests, second.refs, second.lost], [[], [], []]);
  assert.ok(second.objects.length > 0);
  assert.deepEqual((await clean()).objects, []);
  assert.deepEqual((await run(packages({ lua: "release" }))).ran, []);
  assert.deepEqual((await run(packages())).ran, []);
  assert.deepEqual((await run(packages({ lua: "old" }))).ran, ["lua"]);

  // A server that says a listed file is missing is not to be believed.
  const [ref] = await list("refs");
  for (const path of [ref!.name, (await diskStore(remote).getRef(ref!.name))!]) {
    Object.assign(broken, { status: 404, path });
    await assert.rejects(clean(), /doesn't serve it/);
  }
  broken.status = 0;
  for (const { name } of await list("manifests")) await rm(join(remote, "manifests", name));
  await assert.rejects(clean(), /no manifests/);
});

test("the collection has every package and its pinned downloads", () => {
  const target = collection();
  assert.equal(target.source.kind, "tree");
  const paths = target.source.kind === "tree" ? target.source.entries.map(([path]) => path) : [];
  for (const path of ["/sqlite3/out", "/sqlite3/dev", "/zlib/out"]) assert.ok(paths.includes(path));
  assert.ok(downloads(target).length > 3);
});
