// SPDX-License-Identifier: MIT

// Runs the code in the docs as a reader would: copied into a file of its own.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { testAsset } from "../../scripts/test-assets.ts";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(repository, "packages/lowland/dist/cli/cli.js");
const readme = "packages/lowland/README.md";
const files = "docs/recipes/files.md";
const programs = "docs/recipes/programs.md";
const devices = "docs/recipes/devices.md";
const packages = "docs/packages.md";

/** The sections whose JavaScript no test runs, and why. */
const not_run = new Map([
  [`${readme}#Networking`, "`connectTcp` and `resolveDns` are the reader's own"],
  [`${packages}#Use a shared cache`, "there is no store at the address"],
]);

// Beside the package, so that `lowland` resolves as in a project that has it.
const scratch = await mkdtemp(fileURLToPath(new URL("../.snippets-", import.meta.url)));
after(() => rm(scratch, { recursive: true, force: true }));

interface Block {
  readonly section: string;
  readonly language: string;
  readonly code: string;
}

async function read_blocks(page: string): Promise<Block[]> {
  const text = await readFile(join(repository, page), "utf8");
  return text.split(/^##+ /m).flatMap((part) => {
    const section = `${page}#${part.split("\n", 1)[0]}`;
    return [...part.matchAll(/^```(\w*)\n(.*?)^```$/gms)].map(([, language, code]) => ({
      section,
      language: language!,
      code: code!,
    }));
  });
}

const pages = await Promise.all([readme, files, programs, devices, packages].map(read_blocks));
const all = pages.flat();
const used = new Set<Block>();

/** The code blocks below a heading, up to the next one. */
function blocks(page: string, heading: string): string[] {
  const found = all.filter(({ section }) => section === `${page}#${heading}`);
  assert.ok(found.length > 0, `${page} has no code below "${heading}"`);
  for (const block of found) used.add(block);
  return found.map(({ code }) => code);
}

/** One module of several blocks, each of which may import the same names. */
function join_blocks(...parts: string[]): string {
  const imports = new Set<string>();
  const body = parts.join("\n").replace(/^import \{(.*?)\} from (".*?");$/gms, (_, names, from) => {
    for (const name of names.split(",")) {
      if (name.trim()) imports.add(`import { ${name.trim()} } from ${from};`);
    }
    return "";
  });
  return `${[...imports].join("\n")}\n${body}`;
}

const run_node = promisify(execFile);

async function node(...args: string[]): Promise<string> {
  const { stdout } = await run_node(process.execPath, args, {
    cwd: scratch,
    env: { ...process.env, XDG_CACHE_HOME: join(scratch, "cache") },
    timeout: 60_000,
  });
  return stdout;
}

let modules = 0;
async function run(...parts: string[]): Promise<string> {
  const name = `snippet-${++modules}.mts`;
  await writeFile(join(scratch, name), join_blocks(...parts));
  return node(name);
}

// The README's page gets its disk with fetch(). This serves the same paths.
const serve = `
  import { openAsBlob } from "node:fs";
  const root_image = await openAsBlob(${JSON.stringify(await testAsset("rootfs.erofs"))});
  const served = { "/rootfs.erofs": root_image, "/data.csv": new Blob(["a,b\\n"]),
    "https://example.com/app.erofs": root_image };
  globalThis.fetch = async (url, { method, headers } = {}) => {
    const blob = served[url];
    if (!blob) return new Response(null, { status: 404 });
    if (method === "HEAD") return new Response(null, { headers: { "content-length": blob.size } });
    const range = /bytes=(\\d+)-(\\d+)/.exec(headers?.range);
    if (!range) return new Response(blob);
    return new Response(blob.slice(+range[1], +range[2] + 1), { status: 206 });
  };
`;

/** Runs a recipe with the `guest` that it continues from, and what it prints after that. */
async function run_recipe(code: string, ...rest: string[]): Promise<string> {
  const [boot] = blocks(readme, "Usage") as [string];
  const [, before = "", device, after_boot = code] =
    /^(.*)^\/\/ Boot with `(\w+)`, then:\n(.*)$/ms.exec(code) ?? [];
  const machine = device ? boot.replace("[root, agent]", `[root, agent, ${device}]`) : boot;
  // The names that one recipe declares are free for the reader to use again.
  const output = await run(serve, before, machine, "{", after_boot, ...rest, "}");
  const [uname, ...printed] = output.split("\n\n");
  assert.match(uname!, /^Linux /);
  return printed.join("\n\n");
}

test("the README overlays a writable root", async () => {
  const [boot] = blocks(readme, "Usage") as [string];
  const overlay = blocks(readme, "Usage")[1]!;
  const mount = /^await guest\.fs\.mkdir\("\/system"\);.*?enterRoot\("\/system"\);\n/ms;
  assert.match(boot, mount);
  const check = `await guest.fs.writeTextFile("/etc/new", "kept\\n");
    console.log(await guest.fs.readTextFile("/etc/new"));`;
  assert.match(
    await run(
      serve,
      boot.replace(mount, () => overlay),
      check,
    ),
    /kept/,
  );
});

test("the README's entropy device fills /dev/hwrng", async () => {
  const [entropy] = blocks(readme, "Your own devices") as [string];
  const output = await run_recipe(
    `${entropy}\n// Boot with \`entropy\`, then:\n`,
    `const { stdout } = await guest.run(["head", "-c", "64", "/dev/hwrng"]);
     console.log(stdout.length, new Set(stdout).size > 16);`,
  );
  assert.equal(output, "64 true\n");
});

test("the README shares a directory", async () => {
  const [usage] = blocks(readme, "Usage") as [string];
  const [share] = blocks(readme, "Host directory adapters") as [string];
  await mkdir(join(scratch, "share"));
  await run(
    serve,
    usage.split("const agent")[0]!,
    share.replace("/srv/guest-share", "share"),
    `await guest.fs.writeTextFile("/host/from-guest", "hello\\n");`,
  );
  assert.equal(await readFile(join(scratch, "share/from-guest"), "utf8"), "hello\n");
});

test("the README builds a tree", async () => {
  const [module, commands] = blocks(readme, "Building from recipes") as [string, string];
  await writeFile(join(scratch, "system.mts"), module);
  await run_commands(commands);
  assert.equal(await readFile(join(scratch, "root/etc/motd"), "utf8"), "Hello from Lowland\n");

  const [api] = blocks(readme, "Using the JavaScript API") as [string];
  await writeFile(join(scratch, "app"), "");
  assert.equal(await run(api), "Hello from Lowland\n\n");
});

async function run_commands(commands: string) {
  for (const command of commands.trim().split("\n")) {
    const args = /^npx lowland (.*)$/.exec(command)?.[1]!.split(" ");
    assert.ok(args, command);
    await node(cli, ...args);
  }
}

test("files go in and out", async () => {
  const [copy, download] = blocks(files, "Copy files in and out") as [string, string];
  assert.equal(await run_recipe(copy), "hello\n\na.txt\n");
  const check = `console.log(await guest.fs.readTextFile("/tmp/data.csv"));`;
  assert.equal(await run_recipe(download, check), "a,b\n\n");
});

test("a directory is shared read-only", async () => {
  const [share] = blocks(files, "Share a host directory") as [string];
  await mkdir(join(scratch, "src"));
  await writeFile(join(scratch, "src/main.c"), "int main;\n");
  const check = `console.log(await guest.fs.readTextFile("/tmp/src/main.c"));
    await guest.fs.writeTextFile("/tmp/src/new", "").catch(({ code }) => console.log(code));`;
  assert.equal(await run_recipe(share, check), "int main;\n\nEROFS\n");
});

test("a disk is read over HTTP", async () => {
  const [disk] = blocks(files, "Read a large disk over HTTP as needed") as [string];
  const check = `console.log(await guest.fs.readTextFile("/tmp/app/etc/resolv.conf"));`;
  assert.equal(await run_recipe(disk, check), "nameserver 192.0.2.1\n\n");
});

test("a program's output is read", async () => {
  const [ls] = blocks(programs, "Run a program and read its output") as [string];
  const output = await run_recipe(
    ls,
    `await guest.run(["missing"]).catch((error) => console.log(error.name, error.code));`,
  );
  assert.match(
    output,
    /^\{ success: true, code: 0, signal: null \}\n.*^tmp$.*^SystemError ENOENT$/ms,
  );
});

test("a program gets a directory, variables and input", async () => {
  const [options] = blocks(programs, "Give it a directory and variables") as [string];
  assert.equal(await run_recipe(options), "hello from /tmp\n\n");
  const [stream] = blocks(programs, "Give it input and stream its output") as [string];
  assert.match(await run_recipe(stream), /^SHOUT\n\n\{ success: true/);
});

test("a program is stopped", async () => {
  const [stop] = blocks(programs, "Stop a program after a second") as [string];
  assert.equal(await run_recipe(stop), "TimeoutError\n");
});

test("a filesystem in JavaScript has a file", async () => {
  const [clock] = blocks(devices, "Share files that aren't on a disk") as [string];
  assert.match(await run_recipe(clock), /^\d{4}-\d\d-\d\dT[\d:.]+Z\n\n$/);
});

test("a virtio device answers the kernel", async () => {
  const [fixed] = blocks(devices, "Write a virtio device") as [string];
  assert.equal(await run_recipe(fixed), "Uint8Array(4) [ 4, 4, 4, 4 ]\n");
});

test("the package guide builds files", async () => {
  const [module, commands] = blocks(packages, "Build files and directories") as [string, string];
  await writeFile(join(scratch, "system.mts"), module);
  await run_commands(commands);
  assert.match(await readFile(join(scratch, "hello"), "utf8"), /Hello from Lowland/);
});

test("the package guide boots a tree", async () => {
  const [boot] = blocks(packages, "Boot a machine from a tree") as [string, string];
  // SQLite would be compiled first. The rest of the program is as it is.
  const program = boot
    .replace("pkgs.sqlite3()", () => "image(file(root_image))")
    .replace("import { build,", "import { image, build,")
    .replace(/^await guest\.run\(.*$/m, `console.log(await guest.fs.readTextFile("/etc/motd"));`);
  assert.equal(await run(serve, program), "Welcome\n\n");
});

// Making a recipe does no I/O, but checks its names and options.
test("the package guide's recipes are valid", async () => {
  await writeFile(
    join(scratch, "source.json"),
    `{ "url": "https://example.com/", "version": "1", "integrity": "sha256-${"A".repeat(43)}=" }`,
  );
  const [example] = blocks(packages, "Write a package") as [string];
  await writeFile(join(scratch, "example.mts"), example);
  const [install] = blocks(packages, "Boot a machine from a tree").slice(1) as [string];
  const [images, system] = blocks(packages, "Make a disk image or an initramfs") as [
    string,
    string,
  ];
  const [repository_module] = blocks(packages, "Make an APK repository") as [string];
  const setup = `import * as pkgs from "lowland/pkgs";
    import { file, tree } from "lowland/build";
    const init = file(""), files = tree({});`;
  await run(`import example from "./example.mts";
    if (example().dev.name !== "example-dev") throw new Error(example().dev.name);`);
  await run(setup, install, images);
  await run(setup, system);
  await writeFile(join(scratch, "repository.mts"), repository_module);
  await run(`import "./repository.mts";`);
});

test("the package guide's commands are in the CLI", async () => {
  const [command] = blocks(packages, "Build a package from the collection") as [string];
  assert.match(command, /^npx lowland build lowland\/pkgs sqlite3 -o sqlite\n$/);
  await run(`import { sqlite3 } from "lowland/pkgs"; sqlite3();`);
});

test("every block of JavaScript is run, or says why not", () => {
  for (const block of all) {
    if (!/^(js|ts|sh)$/.test(block.language) || used.has(block)) continue;
    if (block.code === "npm install lowland\n") continue;
    assert.ok(not_run.has(block.section), `no test runs this in ${block.section}:\n${block.code}`);
  }
});
