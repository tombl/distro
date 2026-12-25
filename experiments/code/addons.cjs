// Uses each of VS Code's native modules once, in the guest:
//   /usr/bin/node addons.cjs
const assert = require("node:assert");
const fs = require("node:fs");
const { setTimeout: sleep } = require("node:timers/promises");
const modules = "/usr/lib/code/node_modules/";
const dir = fs.mkdtempSync("/root/addons-");
const tests = {
  async pty() {
    const pty = require(modules + "node-pty");
    const p = pty.spawn("/bin/sh", ["-c", "tty; pwd; exit 3"], { cwd: "/usr", cols: 90, rows: 20 });
    let out = "";
    p.onData((data) => (out += data));
    const { exitCode } = await new Promise((resolve) => p.onExit(resolve));
    assert.equal(exitCode, 3);
    assert.match(out, /\/dev\/pts\/\d+\r\n\/usr\r\n/);
  },
  async spdlog() {
    const spdlog = require(modules + "@vscode/spdlog");
    const log = await spdlog.createAsyncRotatingLogger("test", dir + "/test.log", 1 << 20, 2);
    log.info("a line");
    await log.flush();
    await sleep(500);
    assert.match(fs.readFileSync(dir + "/test.log", "utf8"), /a line/);
  },
  async sqlite3() {
    const { Database } = require(modules + "@vscode/sqlite3");
    const db = await new Promise((resolve, reject) => {
      const db = new Database(dir + "/test.db", (error) => (error ? reject(error) : resolve(db)));
    });
    const exec = (sql) =>
      new Promise((resolve, reject) => db.exec(sql, (error) => (error ? reject(error) : resolve())));
    await exec("CREATE TABLE t (a TEXT); INSERT INTO t VALUES ('x'), ('yz')");
    const row = await new Promise((resolve, reject) =>
      db.get("SELECT count(*) n, max(a) m FROM t", (error, row) => (error ? reject(error) : resolve(row))),
    );
    assert.deepEqual({ ...row }, { n: 2, m: "yz" });
    await new Promise((resolve) => db.close(resolve));
  },
  async watcher() {
    const watcher = require(modules + "@parcel/watcher");
    fs.mkdirSync(dir + "/watched/sub", { recursive: true });
    const events = [];
    const subscription = await watcher.subscribe(
      dir + "/watched",
      (error, more) => events.push(...(error ? [String(error)] : more)),
      { ignore: ["**/ignored"] },
    );
    fs.writeFileSync(dir + "/watched/ignored", "x");
    fs.writeFileSync(dir + "/watched/sub/file", "x");
    for (let i = 0; i < 50 && !events.length; i++) await sleep(100);
    await subscription.unsubscribe();
    assert.deepEqual(events, [{ path: dir + "/watched/sub/file", type: "create" }]);
  },
  async watchdog() {
    require(modules + "@vscode/native-watchdog").start(process.pid);
    await sleep(1500);
  },
};
(async () => {
  console.log(process.version, process.arch, process.platform);
  for (const [name, test] of Object.entries(tests)) {
    try {
      await Promise.race([
        test(),
        sleep(15_000).then(() => {
          throw new Error("timed out");
        }),
      ]);
      console.log(name, "ok");
    } catch (error) {
      console.log(name, "FAIL", error);
      process.exitCode = 1;
    }
  }
  fs.rmSync(dir, { recursive: true });
  process.exit();
})();
