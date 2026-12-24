// SPDX-License-Identifier: MIT

// Runs the code in the docs as a reader would, copied into a new project.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { write } from "./build.ts";

const cli = fileURLToPath(new URL("../src/cli/cli.ts", import.meta.url));
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const page = (path: string) => readFile(new URL(`../../../${path}`, import.meta.url), "utf8");

const scratch = await mkdtemp(join(tmpdir(), "lowland-docs-"));
after(() => rm(scratch, { recursive: true, force: true }));

/** The code blocks below a heading, up to the next heading. */
async function blocks(path: string, heading: string) {
  const section = (await page(path)).split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
  assert.ok(section, `${path} has no section "${heading}"`);
  return [...section.matchAll(/^```\w*\n(.*?)^```$/gms)].map(([, code]) => code!);
}

/** Points a snippet's `lowland` imports at this checkout. */
const link = (code: string) =>
  code.replace(/(?<=from ")lowland(\/[\w/]+)?(?=")/g, (specifier) => {
    const { default: built } = manifest.exports[specifier.replace("lowland", ".")];
    return new URL(`../${built.replace("dist", "src").replace(/js$/, "ts")}`, import.meta.url).href;
  });

function node(...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    cwd: scratch,
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(status, 0, stderr);
  return stdout;
}

async function run_snippet(...code: string[]) {
  await writeFile(join(scratch, "snippet.mts"), link(code.join("\n")));
  return node("snippet.mts");
}

test("the package README's example can write to /tmp", async () => {
  const [example] = (await blocks("packages/lowland/README.md", "JavaScript")) as [string];
  const output = await run_snippet(example, `console.log(await guest.run(["touch", "/tmp/x"]));`);
  assert.match(output, /Linux.*code: 0/s);
});

test("the pages that say how to start name the Node.js versions", async () => {
  assert.equal(manifest.engines.node, "^24.20.0 || >=26.7.0");
  for (const path of ["README.md", "docs/recipes/start.md", "packages/lowland/README.md"]) {
    assert.match(await page(path), /Node\.js 24\.20 or later on 24\.x, or 26\.7 or later/, path);
  }
});

test("a writable root keeps its changes on a disk", async () => {
  const [program] = (await blocks("docs/recipes/start.md", "In Node.js")).slice(-1) as [string];
  const [overlay] = (await blocks("docs/recipes/start.md", "Make the whole root writable")) as [
    string,
  ];
  const boot = program
    .replace(/^await guest\.fs\.mkdir\("\/system"\);.*?enterRoot\("\/system"\);\n/ms, () =>
      overlay.replace(
        `"tmpfs", "/rw", { type: "tmpfs" }`,
        `"/dev/disk/by-id/virtio-changes", "/rw", { type: "ext4" }`,
      ),
    )
    .replace("[agent, disk]", "[agent, disk, blockDevice(changes, { serial: 'changes' })]")
    .replace(/"uname", "-a"/, `"sh", "-c", "echo booted >> /root/log; cat /root/log"`);
  assert.match(boot, /upperdir=.*serial: 'changes'|serial: 'changes'.*upperdir=/s);
  await writeFile(join(scratch, "empty"), "");
  node(cli, "image", "-f", "empty:/empty", "--format", "ext4", "--size", "16M", "-o", "rw.ext4");
  const open = `
    import { fileStorage } from "lowland/node";
    const changes = await fileStorage("rw.ext4", { writable: true });
  `;
  const save = `await guest.shutdown();`;
  assert.equal(await run_snippet(open, boot, save), "booted\n\n");
  assert.equal(await run_snippet(open, boot, save), "booted\nbooted\n\n");
});

test("the first package recipe builds in a CommonJS project", async () => {
  const [module, commands] = (await blocks(
    "docs/recipes/packages.md",
    "Build files and directories",
  )) as [string, string];
  const name = /lowland build \.\/(\S+)/.exec(commands)![1]!;
  // `npm init` writes this type.
  await writeFile(join(scratch, "package.json"), `{ "type": "commonjs" }`);
  await writeFile(join(scratch, name), link(module));
  for (const command of commands.trim().split("\n")) {
    node(cli, ...command.replace("npx lowland ", "").split(" "), "--no-cache");
  }
  assert.match(await readFile(join(scratch, "hello"), "utf8"), /Hello from Lowland/);
});

test("a guest allowed one host reaches no other", async () => {
  const [program] = (await blocks("docs/recipes/start.md", "In Node.js")).slice(-1) as [string];
  const [network] = (await blocks("docs/recipes/networking.md", "Allow only one host")) as [string];
  const output = await run_snippet(
    `globalThis.fetch = async (request) => new Response("fetched " + request.url);`,
    network,
    program.replace("[agent, disk]", "[agent, disk, nic]"),
    `async function wget(...args) {
      const { stdout, stderr, status } = await guest.run(["wget", "-T", "5", "-O", "-", ...args]);
      const decode = (bytes) => new TextDecoder().decode(bytes);
      return status.code === 0 ? decode(stdout) : "failed: " + decode(stderr);
    }
    console.log(JSON.stringify([
      await wget("http://example.com/page"),
      await wget("http://other.example/"),
      await wget("--header", "Host: other.example", "http://example.com/"),
      await wget("http://198.51.100.1/"),
    ]));`,
  );
  const [allowed, name, header, address] = JSON.parse(output.trim().split("\n").at(-1)!);
  assert.equal(allowed, "fetched https://example.com/page");
  assert.match(name, /^failed: .*bad address/s);
  assert.match(header, /^failed: .*403/s);
  assert.match(address, /^failed: .*unreachable/s);
});

test("the host fetches from a server in the guest", async () => {
  const [program] = (await blocks("docs/recipes/start.md", "In Node.js")).slice(-1) as [string];
  const [network] = (await blocks(
    "docs/recipes/networking.md",
    "Reach the web from a browser",
  )) as [string];
  const [server] = (await blocks(
    "docs/recipes/networking.md",
    "Fetch from a server in the guest",
  )) as [string];
  const output = await run_snippet(
    network,
    program.replace("[agent, disk]", "[agent, disk, nic]"),
    server,
  );
  assert.match(output, /Hello\n/);
});

test("the import map has every entry point that runs in a page", async () => {
  const [map] = (await blocks("docs/recipes/start.md", "In a web page without a bundler")) as [
    string,
  ];
  const { imports } = JSON.parse(map.replace(/<.*>/g, ""));
  for (const name of ["", "/machine", "/devices", "/network", "/guest", "/image", "/browser"]) {
    const { default: built } = manifest.exports[`.${name}`];
    assert.equal(imports[`lowland${name}`], built.replace("./", "/node_modules/lowland/"));
  }
});

test("the changelog names only what the package exports", async () => {
  const unreleased = (await page("CHANGELOG.md")).split("\n## ")[1]!;
  const exported = new Set<string>();
  for (const name of Object.keys(manifest.exports)) {
    const { default: built } = manifest.exports[name];
    const url = new URL(`../${built.replace("dist", "src").replace(/js$/, "ts")}`, import.meta.url);
    for (const key of Object.keys(await import(url.href))) exported.add(key);
  }
  for (const [, name] of unreleased.matchAll(/`(\w+)\(\)`/g)) assert.ok(exported.has(name!), name);
  for (const [, name] of unreleased.matchAll(/`lowland(\/[\w/]+)`/g)) {
    assert.ok(manifest.exports[`.${name}`], name);
  }
});

test("the API reference names every entry point", async () => {
  const index = await page("docs/reference/README.md");
  for (const name of Object.keys(manifest.exports)) {
    assert.ok(index.includes(`\`${name.replace(".", "lowland")}\``), name);
  }
});

test("the C recipe compiles a program without Nix", async () => {
  const [module, commands] = (await blocks("docs/recipes/software.md", "Compile a program")) as [
    string,
    string,
  ];
  await mkdir(join(scratch, "src"));
  await writeFile(
    join(scratch, "src/hello.c"),
    `#include <stdio.h>\nint main(void) { puts("hello from C"); }\n`,
  );
  await writeFile(join(scratch, "hello.mts"), link(module));
  const [compile, ...rest] = commands.trim().split("\n") as [string, ...string[]];
  assert.equal(compile, "npx lowland build ./hello.mts -o hello");
  // Built here to use the tests' store, which has the compiler.
  const { default: recipe } = await import(pathToFileURL(join(scratch, "hello.mts")).href);
  await write(recipe(), join(scratch, "hello"));
  const outputs = rest.map((command) => node(cli, ...command.split(" ").slice(2)));
  assert.equal(outputs.at(-1), "hello from C\n");
});
