// The packaged Go programs, each doing real work in one shared guest. The
// image (go-programs.erofs) installs them with BusyBox and nothing else.

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  bootLinux,
  check,
  installedVersions,
  run,
  suiteAsset,
  type Linux,
} from "../../vm-test/driver.ts";

const image = await suiteAsset("go-programs", "go-programs.erofs");
const encoder = new TextEncoder();
const env = { HOME: "/tmp/home" };

// Each program works in a directory of its own, so the subtests can share
// the machine without seeing each other's files.
async function workdir(linux: Linux, name: string) {
  const cwd = `/tmp/${name}`;
  await linux.fs.mkdir(cwd, { recursive: true });
  return cwd;
}

/** The program reports the version its package was built from. */
async function assertVersion(linux: Linux, version: string, argv: string[]) {
  const output = await run(linux, argv, { env });
  assert.equal(output.code, 0, `${argv.join(" ")} failed: ${output.stdout}${output.stderr}`);
  const words = `${output.stdout} ${output.stderr}`.split(/\s+/);
  assert.ok(
    words.includes(version) || words.includes(`v${version}`),
    `${argv.join(" ")} did not report ${version}: ${output.stdout}${output.stderr}`,
  );
}

const programs: Record<string, (t: TestContext, linux: Linux, version: string) => Promise<void>> = {
  async age(_t, linux, version) {
    await assertVersion(linux, version, ["age", "--version"]);
    await assertVersion(linux, version, ["age-keygen", "-version"]);
    const cwd = await workdir(linux, "age");
    const payload = "secret payload\n";
    await linux.fs.writeFile(`${cwd}/plain`, encoder.encode(payload));
    await check(linux, ["age-keygen", "-o", "key"], { cwd, env });
    const recipient = await check(linux, ["age-keygen", "-y", "key"], { cwd, env });
    assert.match(recipient, /^age1[0-9a-z]+\n$/);
    await linux.fs.writeFile(`${cwd}/recipient`, encoder.encode(recipient));
    await check(linux, ["age", "-R", "recipient", "-o", "encrypted", "plain"], { cwd, env });
    const encrypted = await linux.fs.readFile(`${cwd}/encrypted`);
    assert.ok(!Buffer.from(encrypted).includes(payload), "the payload was not encrypted");
    await check(linux, ["age", "-d", "-i", "key", "-o", "decrypted", "encrypted"], { cwd, env });
    assert.equal(await linux.fs.readTextFile(`${cwd}/decrypted`), payload);
  },

  async caddy(t, linux, version) {
    await assertVersion(linux, version, ["caddy", "version"]);
    const cwd = await workdir(linux, "caddy");
    const index = "served by caddy\n";
    await linux.fs.mkdir(`${cwd}/www`);
    await linux.fs.writeFile(`${cwd}/www/index.html`, encoder.encode(index));
    const server = await linux.spawn(
      ["caddy", "file-server", "--listen", "127.0.0.1:8080", "--root", `${cwd}/www`],
      { cwd, env },
    );
    // Caddy logs to stderr; keep draining it so it never blocks on the pipe.
    const log = Promise.all([
      new Response(server.stdout).text(),
      new Response(server.stderr).text(),
    ]).then((parts) => parts.join(""));
    let exited = false;
    void server.status.then(
      () => (exited = true),
      () => (exited = true),
    );
    t.after(() => server.kill("SIGKILL").catch(() => {}));

    let response: string | undefined;
    for (let attempt = 0; attempt < 10 && !exited; attempt++) {
      const fetched = await run(linux, [
        "wget",
        "-q",
        "-T",
        "2",
        "-O",
        "-",
        "http://127.0.0.1:8080/",
      ]);
      if (fetched.code === 0) {
        response = fetched.stdout;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    await server.kill();
    await server.status.catch(() => {});
    assert.equal(response, index, `HTTP request failed or differed; caddy said:\n${await log}`);
  },

  async fzf(_t, linux, version) {
    await assertVersion(linux, version, ["fzf", "--version"]);
    const matches = await check(linux, ["fzf", "--filter=need"], {
      input: "alpha\nneedle\nomega\n",
      env,
    });
    assert.equal(matches, "needle\n");
  },

  async restic(_t, linux, version) {
    await assertVersion(linux, version, ["restic", "version"]);
    const cwd = await workdir(linux, "restic");
    const resticEnv = { ...env, RESTIC_PASSWORD: "testing", RESTIC_REPOSITORY: `${cwd}/repo` };
    const data = "recover this file\n";
    await linux.fs.mkdir(`${cwd}/original`);
    await linux.fs.writeFile(`${cwd}/original/data`, encoder.encode(data));
    await check(linux, ["restic", "init"], { cwd, env: resticEnv });
    await check(linux, ["restic", "backup", `${cwd}/original`], { cwd, env: resticEnv });
    await check(linux, ["restic", "restore", "latest", "--target", `${cwd}/recovered`], {
      cwd,
      env: resticEnv,
    });
    assert.equal(await linux.fs.readTextFile(`${cwd}/recovered${cwd}/original/data`), data);
  },

  async shfmt(_t, linux, version) {
    await assertVersion(linux, version, ["shfmt", "--version"]);
    const formatted = await check(linux, ["shfmt", "-i", "2"], {
      input: "if true;then\necho   ok\nfi\n",
      env,
    });
    assert.equal(formatted, "if true; then\n  echo ok\nfi\n");
  },

  async yq(_t, linux, version) {
    await assertVersion(linux, version, ["yq", "--version"]);
    const cwd = await workdir(linux, "yq");
    await linux.fs.writeFile(`${cwd}/input.yml`, encoder.encode("answer: 41\n"));
    await check(linux, ["yq", "-i", ".answer += 1", "input.yml"], { cwd, env });
    assert.equal(await check(linux, ["yq", "-r", ".answer", "input.yml"], { cwd, env }), "42\n");
  },
};

test("Go programs", { timeout: 600_000 }, async (t) => {
  // Two CPUs, so a server and its client both make progress.
  await using linux = await bootLinux({ image, cpus: 2 });
  await linux.fs.mkdir(env.HOME, { recursive: true });
  const versions = await installedVersions(linux);

  for (const [name, exercise] of Object.entries(programs)) {
    await t.test(name, async (t) => {
      const version = versions.get(name);
      assert.ok(version, `the image does not install ${name}`);
      await exercise(t, linux, version);
    });
  }
});
