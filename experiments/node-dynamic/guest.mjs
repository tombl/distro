// Runs a command in a Lowland guest, for programs that a build runs and for tests.
// usage: guest.mjs [--cpus N] [--share DIR]... [--root DIR]... [--time] -- command...
//
// Each --share is mounted at its own path. Each --root is a package's output or
// a directory; its bin, lib, usr and etc are copied into the guest's /. The
// command's directory is the host's.
import { createReadStream, readFileSync } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";

const lowland = process.env.LOWLAND ?? `${process.env.HOME}/nodebuild/lowland`;
const { blockDevice, bootMachine, bootConsole, entropyDevice, fileSystemDevice } = await import(
  `${lowland}/dist/machine/index.js`
);
const { guestAgent } = await import(`${lowland}/dist/guest/index.js`);
const { NodeFS } = await import(`${lowland}/dist/node/fs.js`);

const { values, positionals: argv } = parseArgs({
  allowPositionals: true,
  options: {
    cpus: { type: "string", default: "2" },
    share: { type: "string", multiple: true, default: [] },
    root: { type: "string", multiple: true, default: [] },
    cwd: { type: "string", default: process.cwd() },
    env: { type: "string", multiple: true, default: [] },
    console: { type: "boolean", default: false },
    time: { type: "boolean", default: false },
  },
});

const agent = guestAgent();
let log = "";
const decoder = new TextDecoder();
const kernel = new WritableStream({
  write(chunk) {
    const text = typeof chunk === "string" ? chunk : decoder.decode(chunk);
    log += text;
    if (values.console) process.stderr.write(text);
  },
});
const disk = readFileSync(process.env.LOWLAND_ROOT ?? `${process.env.HOME}/nodebuild/root`);
const root = blockDevice({
  capacity: disk.byteLength,
  read(offset, target) {
    const source = disk.subarray(offset, offset + target.byteLength);
    target.set(source);
    return source.byteLength;
  },
});
const machine = await bootMachine({
  cpus: Number(values.cpus),
  plugins: [
    root,
    agent,
    entropyDevice(),
    bootConsole(kernel),
    ...values.share.map((path, i) =>
      fileSystemDevice(new NodeFS(path), { tag: `share${i}`, cache: false }),
    ),
  ],
});
export const guest = agent;

async function copy(from, to) {
  const info = await lstat(from);
  if (info.isSymbolicLink()) {
    await agent.fs.symlink(await readlink(from), to);
  } else if (info.isDirectory()) {
    await agent.fs.mkdir(to, { recursive: true });
    for (const name of await readdir(from)) await copy(join(from, name), join(to, name));
  } else {
    await agent.fs.writeFile(to, ReadableStream.from(createReadStream(from)));
    await agent.fs.chmod(to, info.mode & 0o777);
  }
}

let code = 1;
try {
  for (const root of values.root)
    for (const name of await readdir(root)) await copy(join(root, name), `/${name}`);
  for (const [i, path] of values.share.entries()) {
    await agent.fs.mkdir(path, { recursive: true });
    await agent.mount(`share${i}`, path, { type: "virtiofs" });
  }
  await agent.fs.mkdir(values.cwd, { recursive: true });
  await agent.run(["ifconfig", "lo", "up"]);
  const env = Object.fromEntries(values.env.map((v) => v.split(/=(.*)/s).slice(0, 2)));
  const start = performance.now();
  const child = await agent.exec(argv, { cwd: values.cwd, env });
  await child.stdin.close().catch(() => {});
  const pipe = async (stream, to) => {
    for await (const chunk of stream) to.write(chunk);
  };
  await Promise.all([pipe(child.stdout, process.stdout), pipe(child.stderr, process.stderr)]);
  const status = await child.status;
  if (values.time) console.error(`${((performance.now() - start) / 1000).toFixed(2)} s`);
  code = status.success ? 0 : status.code || 1;
  if (status.signal !== null) console.error(`${argv[0]}:`, status);
} catch (error) {
  console.error(error, log.slice(-3000));
}
process.exit(code);
