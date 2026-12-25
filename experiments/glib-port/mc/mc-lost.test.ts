import test from "node:test";
import { fixture } from "/home/user/workspace/glib/packages/lowland/test/pkgs/fixture.ts";
import { boot } from "/home/user/workspace/glib/packages/lowland/test/pkgs/guest.ts";
import { Screen } from "/home/user/workspace/glib/packages/lowland/test/guest/screen.ts";
import { mc } from "/home/user/workspace/glib/packages/lowland/src/pkgs/index.ts";
const wait = (ms: number) => new Promise((f) => setTimeout(f, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\([0B]/g, "|").replace(/\|+/g, "|");
for (const [name, home, before, between] of [
  ["as in the test", "/tmp", 0, 0],
  ["wait before", "/tmp", 3000, 0],
  ["wait between", "/tmp", 0, 2000],
  ["wait both", "/tmp", 3000, 2000],
  ["wait both, HOME=/root", "/root", 3000, 2000],
] as const) test(name, { timeout: 90000 }, async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, mc(), options, { cpus: 2 });
  await guest.sh("mkdir -p /root /dev/pts from to; mount -t devpts devpts /dev/pts; echo hello >from/file");
  const child = await guest.spawn(["mc", "/tmp/from", "/tmp/to"], {
    env: { TERM: "xterm-256color", SHELL: "/bin/sh", HOME: home, LANG: "C.UTF-8" },
    terminal: { rows: 24, columns: 80 },
  });
  const s = new Screen(child);
  await s.expect(/Quit/);
  const at = s.output.length;
  await wait(before);
  const typed = s.output.length;
  await s.type("x=5\r"); await wait(between);
  await s.type("echo $x >/tmp/x\r"); await wait(5000);
  console.log(`== ${name}\nX=`, await guest.sh("cat /tmp/x 2>&1 || true"),
    "\nBETWEEN", clean(s.output.slice(at, typed)).slice(-400),
    "\nAFTER", clean(s.output.slice(typed)).slice(-900));
});
