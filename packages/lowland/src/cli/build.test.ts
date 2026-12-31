// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import * as fs from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { integrity, memoryStore } from "../build/index.ts";
import { s3_server } from "../../test/s3.ts";
import { parse_build_args } from "./build.ts";
import { UsageError } from "./usage.ts";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const library = JSON.stringify(new URL("../build/index.ts", import.meta.url).href);
const erofs = JSON.stringify(new URL("../erofs/index.ts", import.meta.url).href);

describe("lowland build arguments", () => {
  it("parses every option", () => {
    assert.deepEqual(
      parse_build_args([
        "./system.ts",
        "image",
        "-o",
        "app.erofs",
        "-j",
        "4",
        "-v",
        "--store",
        "cache",
        "--cache",
        "https://a.example/s",
        "--cache",
        "s3://b/dir",
        "--no-cache",
        "--no-scratch",
        "--offline",
        "--plain",
      ]),
      {
        module: "./system.ts",
        export: "image",
        output: "app.erofs",
        jobs: 4,
        store: "cache",
        caches: [new URL("https://a.example/s"), new URL("s3://b/dir")],
        published_cache: false,
        push: [],
        scratch: false,
        offline: true,
        plain: true,
        quiet: false,
        verbose: true,
        json: false,
      },
    );
  });

  it("needs only a module", () => {
    assert.deepEqual(parse_build_args(["lowland/pkgs"]), {
      module: "lowland/pkgs",
      export: undefined,
      output: undefined,
      jobs: undefined,
      store: undefined,
      caches: [],
      published_cache: true,
      push: [],
      scratch: true,
      offline: false,
      plain: false,
      quiet: false,
      verbose: false,
      json: false,
    });
  });

  it("returns undefined for --help", () => {
    assert.equal(parse_build_args(["--help"]), undefined);
  });

  for (const [args, message] of [
    [[], /^missing <module>$/],
    [["m", "a", "b"], /^unexpected argument b$/],
    [["m", "-o", ""], /^--output expects a path$/],
    [["m", "--store", ""], /^--store expects a path$/],
    [["m", "-j", "0"], /^--jobs expects a positive whole number, got 0$/],
    [["m", "--cache", "./dir"], /^--cache expects an https:\/\/ or s3:\/\/ URL, got \.\/dir$/],
    [["m", "--push", "s3:"], /^--push expects an https:\/\/ or s3:\/\/ URL, got s3:$/],
    [
      ["m", "--push", "https://a.example"],
      /^--push expects an s3:\/\/ URL, because .* can only be read$/,
    ],
    [["m", "--push", "s3://b", "--offline"], /^--offline and --push conflict$/],
    [["m", "-q", "-v"], /^--quiet and --verbose conflict$/],
    [["m", "-o", "-", "--json"], /both write to stdout$/],
    [["m", "--print-ref"], /Unknown option '--print-ref'/],
  ] as const) {
    it(`rejects ${JSON.stringify(args)}`, () => {
      assert.throws(
        () => parse_build_args(args),
        (error) => error instanceof UsageError && message.test(error.message),
      );
    });
  }
});

describe("lowland build", () => {
  let root: string;
  let project: string;

  const lowland = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [cli, "build", "--no-cache", "--store", join(root, "store"), ...args],
      { cwd: project },
    );
    return { status, stdout, stderr: stderr.toString() };
  };

  before(async () => {
    root = await fs.mkdtemp(join(tmpdir(), "lowland-cli-build-"));
    // A directory whose name only survives a correctly encoded file URL.
    project = join(root, "a #1 %20");
    const pkg = join(project, "node_modules/recipes");
    await fs.mkdir(pkg, { recursive: true });
    await fs.mkdir(join(project, "directory"));
    const files = {
      "modes.ts": `
        import { file, image } from ${library};
        import { packTree } from ${erofs};
        const app = { type: "file", mode: 0o4755, data: new Uint8Array(1) } as const;
        const tmp = { type: "directory", mode: 0o1777, entries: { app } } as const;
        export default image(file(packTree({ type: "directory", entries: { tmp } })));
      `,
      "system.ts": `
        import { file, merge, symlink, tree, type Artifact } from ${library};
        const bytes: Uint8Array = Uint8Array.from({ length: 256 }, (_, i) => i);
        let calls: number = 0;
        export const binary: Artifact = file(bytes, { mode: 0o755 });
        export const link = symlink("missing/target");
        export const recipe = (...args: unknown[]) => file(\`\${++calls} \${args.length}\`);
        export const number = 1;
        export const broken = (): Artifact => { throw new TypeError("a broken recipe"); };
        export const foreign = { source: { kind: "file" } };
        export default tree({ "/bin/app": binary, "/private": file("x", { mode: 0o600 }), "/app": symlink("bin/app") });
      `,
      "throws.ts": `const settings: { deep?: { value: 1 } } = {};\nexport default settings.deep!.value;\n`,
      "syntax.ts": "export default (;\n",
      "directory/index.js": "export default 1;\n",
      "node_modules/recipes/package.json": JSON.stringify({
        type: "module",
        exports: { "./tools": { require: "./wrong.cjs", import: "./tools.js" } },
      }),
      "node_modules/recipes/wrong.cjs": "module.exports = 1;\n",
      "node_modules/recipes/tools.js": `import { file } from ${library};\nexport const tool = () => file("tool");\n`,
    };
    for (const [path, text] of Object.entries(files)) await fs.writeFile(join(project, path), text);
  });
  after(() => fs.rm(root, { recursive: true, force: true }));

  it("writes nothing to stdout by default", () => {
    const result = lowland("./system.ts");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
  });

  it("writes a tree with its modes and links", async () => {
    const result = lowland("./system.ts", "-o", "out");
    assert.equal(result.status, 0, result.stderr);
    const out = join(project, "out");
    assert.deepEqual((await fs.readdir(out)).sort(), ["app", "bin", "private"]);
    assert.equal((await fs.stat(join(out, "bin/app"))).mode & 0o7777, 0o755);
    assert.equal((await fs.stat(join(out, "private"))).mode & 0o7777, 0o600);
    assert.equal(await fs.readlink(join(out, "app")), "bin/app");
  });

  it("keeps a sticky bit but drops set-id bits", async () => {
    const result = lowland("./modes.ts", "-o", "modes");
    assert.equal(result.status, 0, result.stderr);
    assert.equal((await fs.stat(join(project, "modes/tmp"))).mode & 0o7777, 0o1777);
    assert.equal((await fs.stat(join(project, "modes/tmp/app"))).mode & 0o7777, 0o755);
  });

  it("writes a file's exact bytes to a path or stdout", async () => {
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    assert.equal(lowland("./system.ts", "binary", "-o", "app.erofs").status, 0);
    assert.deepEqual(await fs.readFile(join(project, "app.erofs")), bytes);
    assert.equal((await fs.stat(join(project, "app.erofs"))).mode & 0o7777, 0o755);
    const result = lowland("./system.ts", "binary", "-o", "-");
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout, bytes);
  });

  it("writes a symlink as one", async () => {
    assert.equal(lowland("./system.ts", "link", "-o", "link").status, 0);
    assert.equal(await fs.readlink(join(project, "link")), "missing/target");
  });

  it("replaces a file with a file, and nothing else", async () => {
    await fs.writeFile(join(project, "old"), "old");
    assert.equal(lowland("./system.ts", "binary", "-o", "old").status, 0);
    assert.equal((await fs.readFile(join(project, "old"))).length, 256);
    assert.equal((await fs.stat(join(project, "old"))).mode & 0o777, 0o755);

    await fs.writeFile(join(project, "kept"), "precious");
    await fs.mkdir(join(project, "kept-dir"));
    await fs.symlink("elsewhere", join(project, "kept-link"));
    for (const [name, path] of [
      ["default", "kept"],
      ["link", "kept"],
      ["binary", "kept-dir"],
      ["binary", "kept-link"],
    ]) {
      const result = lowland("./system.ts", name!, "-o", path!);
      assert.equal(result.status, 125);
      assert.match(result.stderr, new RegExp(`lowland build: ${path} already exists\n$`));
    }
    assert.deepEqual(
      (await fs.readdir(project)).filter((name) => /^(old|kept)\./.test(name)),
      [],
    );
    assert.equal(await fs.readFile(join(project, "kept"), "utf8"), "precious");
    await assert.rejects(fs.lstat(join(project, "elsewhere")), { code: "ENOENT" });
  });

  it("cleans the default store, but not one with a name", async () => {
    const env = { ...process.env, XDG_CACHE_HOME: join(root, "cache") };
    const args = [cli, "build", "--no-cache", "./system.ts", "binary"];
    assert.equal(spawnSync(process.execPath, args, { cwd: project, env }).status, 0);
    assert.equal(lowland("./system.ts", "binary").status, 0);
    await fs.access(join(root, "cache/lowland/build/pruned"));
    await assert.rejects(fs.access(join(root, "store/pruned")), { code: "ENOENT" });
  });

  it("writes only files to stdout", () => {
    const result = lowland("./system.ts", "-o", "-");
    assert.equal(result.status, 125);
    assert.equal(result.stdout.length, 0);
    assert.match(result.stderr, /--output - needs a file, not a tree/);
  });

  it("describes the result with --json", () => {
    const json = (...args: string[]) => JSON.parse(lowland(...args, "--json").stdout.toString());
    const tree = json("./system.ts");
    assert.equal(tree.kind, "tree");
    assert.match(tree.hash, /^[0-9a-f]{64}$/);
    assert.deepEqual(json("./system.ts", "link"), { kind: "symlink", target: "missing/target" });
  });

  it("calls a recipe once without arguments", () => {
    assert.equal(lowland("./system.ts", "recipe", "-o", "-").stdout.toString(), "1 0");
  });

  it("resolves package subpaths from the current directory with import conditions", () => {
    const result = lowland("recipes/tools", "tool", "-o", "-");
    assert.equal(result.stdout.toString(), "tool", result.stderr);
  });

  for (const [args, message] of [
    [["system.ts"], /Cannot find package 'system\.ts' imported from/],
    [["./system"], /Cannot find module/],
    [["./directory"], /Directory import .* is not supported/],
    [["recipes"], /No "exports" main defined/],
    [["./throws.ts"], /cannot import \.\/throws\.ts\nTypeError: .*\n\s+at .*throws\.ts:2:\d+\n$/],
    [["./syntax.ts"], /syntax\.ts:1\n/],
    [
      ["./system.ts", "nothing"],
      /^lowland build: \.\/system\.ts has no export nothing; it exports /,
    ],
    [["recipes/tools"], /has no default export; it exports tool\n$/],
    [["./system.ts", "number"], /export number of \.\/system\.ts is not an artifact/],
    [["./system.ts", "broken"], /failed\nTypeError: a broken recipe\n\s+at .*system\.ts:/],
    [["./system.ts", "foreign"], /comes from another copy of lowland/],
  ] as const) {
    it(`explains why ${args.join(" ")} cannot load`, () => {
      const result = lowland(...args);
      assert.equal(result.status, 125);
      assert.match(result.stderr, message);
      assert.doesNotMatch(result.stderr, /node:internal|Usage:|Warning/);
    });
  }

  // The server runs in this process, so the command has to run beside it.
  async function serve(t: TestContext, listener: RequestListener) {
    const server = createServer(listener).listen(0, "127.0.0.1");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    await once(server, "listening");
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const start = (...args: string[]) => run([cli, "build", "--no-cache", ...args]);

  function run(args: string[], env = {}) {
    const child = spawn(process.execPath, args, {
      cwd: project,
      env: { ...process.env, ...env },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    const done = once(child, "close").then(([status]) => ({ status, stdout, stderr }));
    return { child, done };
  }

  it("fills the local store from --cache, which --offline ignores", async (t) => {
    const blob = new Blob(["remote"]);
    const hash = await memoryStore().put(blob);
    const requests: (string | undefined)[] = [];
    const url = await serve(t, (request, response) => {
      requests.push(request.url);
      if (request.url === `/store/objects/${hash}`) response.end("remote");
      else response.writeHead(404).end();
    });
    await fs.writeFile(
      join(project, "remote.ts"),
      `import { fetch } from ${library};\nexport default fetch("${url}/source", "${integrity(hash)}");\n`,
    );
    const args = ["./remote.ts", "-o", "-", "--store", join(root, "remote-store")];
    const cache = ["--cache", `${url}/store`];

    const offline = await start(...args, ...cache, "--offline").done;
    assert.equal(offline.status, 125);
    assert.match(offline.stderr, /offline/);
    assert.deepEqual(requests, []);

    assert.equal((await start(...args, ...cache).done).stdout, "remote");
    assert.deepEqual(requests, [`/store/objects/${hash}`]);
    assert.equal((await start(...args, "--offline").done).stdout, "remote");
  });

  it("looks in the published cache, and goes on without it if it can't be reached", async (t) => {
    const requests: string[] = [];
    let status = 404;
    const url = await serve(t, (request, response) => {
      requests.push(request.url!);
      response.writeHead(status).end();
    });
    const redirect = `
      const { fetch } = globalThis;
      globalThis.fetch = (url, init) =>
        fetch(String(url).replace("https://cache.low.land", ${JSON.stringify(url)}), init);
    `;
    const preload = `data:text/javascript,${encodeURIComponent(redirect)}`;
    const sources = ["one", "two"].map((name) => `${url}/${name}`);
    await fs.writeFile(
      join(project, "sources.ts"),
      `import { fetch, tree } from ${library};
      export default tree({
        "/1": fetch("${sources[0]}", "${integrity("a".repeat(64))}"),
        "/2": fetch("${sources[1]}", "${integrity("b".repeat(64))}"),
      });`,
    );
    const build = async (...args: string[]) => {
      requests.length = 0;
      const store = join(root, "published-store");
      const command = [cli, "build", "./sources.ts", "--store", store, ...args];
      const { stderr } = await run(["--import", preload, ...command]).done;
      return { stderr, asked: requests.filter((path) => path.startsWith("/objects/")).length };
    };
    const reached = await build();
    assert.equal(reached.asked, 2);
    assert.doesNotMatch(reached.stderr, /shared cache/);
    assert.equal((await build("--no-cache")).asked, 0);
    assert.equal((await build("--offline")).asked, 0);
    status = 403;
    const { stderr } = await build();
    const warnings = stderr.match(/going on without the shared cache: .*/g);
    assert.equal(warnings?.length, 1, stderr);
    assert.match(warnings[0]!, /403/);
  });

  it("copies results to --push, which needs its key before anything is built", async (t) => {
    const server = await s3_server(t);
    await fs.writeFile(
      join(project, "pushed.ts"),
      `import { fetch } from ${library};
      console.error("imported");
      export default fetch("data:,pushed", "${integrity(await memoryStore().put(new Blob(["pushed"])))}");`,
    );
    const args = [cli, "build", "--no-cache", "./pushed.ts", "--push", "s3://bucket/dir"];
    const store = ["--store", join(root, "push-store")];
    const without = await run([...args, ...store], { AWS_SECRET_ACCESS_KEY: "" }).done;
    assert.equal(without.status, 125);
    assert.match(
      without.stderr,
      /^lowland build: set AWS_ACCESS_KEY_ID, .* to use s3:\/\/bucket\n$/,
    );

    // The second build has nothing left to send.
    for (const sent of [["HEAD", "PUT"], ["HEAD"]]) {
      server.requests.length = 0;
      const { status, stderr } = await run([...args, ...store], server.env).done;
      assert.equal(status, 0, stderr);
      assert.deepEqual(
        server.requests.map((request) => request.split(" ")[0]),
        sent,
      );
    }

    const cache = ["--cache", "s3://bucket/dir", "--store", join(root, "pull-store"), "-o", "-"];
    server.requests.length = 0;
    const pulled = await run([...args.slice(0, 4), ...cache], server.env).done;
    assert.equal(pulled.stdout, "pushed", pulled.stderr);
    assert.match(server.requests.join(), /^GET \/bucket\/dir\/objects\/[0-9a-f]{64}$/);
  });

  it("stops at a signal and exits with its status", async (t) => {
    const requested = Promise.withResolvers<void>();
    const url = await serve(t, () => requested.resolve());
    await fs.writeFile(
      join(project, "slow.ts"),
      `import { host } from ${library};\nexport default host("${url}/never");\n`,
    );
    const { child, done } = start("./slow.ts", "-o", "never", "--store", join(root, "slow-store"));
    await requested.promise;
    child.kill("SIGINT");
    assert.deepEqual(await done, { status: 130, stdout: "", stderr: "" });
    await assert.rejects(fs.lstat(join(project, "never")), { code: "ENOENT" });
  });
});
