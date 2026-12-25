p="packages/browser-tests/app.js"; s=open(p).read()
i=s.index("async function runInstalledSystem(path, cpus, args = [])")
s=s.replace("async function runInstalledSystem(path, cpus, args = [])","async function runInstalledSystem(path, cpus)").replace("  const machine = await bootMachine({\n    args,\n    cpus,","  const machine = await bootMachine({\n    cpus,")
a=s.index("// Without `endless`"); b=s.index("globalThis.opfsVirtioFileSystem = async")
s=s[:a]+s[b:]
new = r'''// A loop in BusyBox's awk makes no system calls.
const compute = `awk 'BEGIN { while (1) i++ }'`;

globalThis.killBusy = () =>
  withGuest(
    async (guest) => {
      const script = `
        for signal in KILL TERM INT; do
          ${compute} & pid=$!
          sleep 0.3; kill -$signal $pid; wait $pid; echo $signal $?
        done
        timeout 1 ${compute}; echo timeout $?
        # These enter the kernel at random times, to race with the kill.
        i=0
        while [ $i -lt 30 ]; do
          awk 'BEGIN { srand('$i'); while (1) { for (j = rand() * 5000; j > 0; j--); print > "/dev/null"; fflush() } }' &
          pid=$!; sleep 0.1; kill -KILL $pid; wait $pid; [ $? = 137 ] || exit 1
          i=$((i+1))
        done
        echo races $i`;
      return collectProcess(await guest.exec(["sh", "-c", script]));
    },
    { cpus: 2 },
  );

globalThis.shareBusyCpu = () =>
  withGuest(async (guest) => {
    const script = `
      ${compute} & a=$!
      ${compute} & b=$!
      sleep 0.3
      ls / >/dev/null && echo program
      mkdir /tmp/mount && mount -t tmpfs tmpfs /tmp/mount && umount /tmp/mount && echo unmount
      sync && echo sync
      echo 1 > /proc/sys/vm/drop_caches && echo caches
      # It loses the CPU while it computes, and still gets the right sum.
      awk 'BEGIN { for (i = 0; i < 10000000; i++) sum += i; print sum }'
      kill -KILL $a $b; wait $a; echo $?; wait $b; echo $?`;
    return collectProcess(await guest.exec(["sh", "-c", script]));
  });

'''
k=s.index("// Counts the 4 GiB shared memories")
s=s[:k]+new+s[k:]
open(p,"w").write(s)
open("packages/browser-tests/tests/kill-busy.spec.js","w").write('''import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  page.on("console", (message) => console.log(`[browser] ${message.text()}`));
  page.on("pageerror", (error) => console.error(`[browser] ${error.stack ?? error}`));
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => typeof globalThis.killBusy)).toBe("function");
});

test("signals end programs that never enter the kernel", async ({ page }) => {
  const { stdout, status } = await page.evaluate(() => globalThis.killBusy());
  expect(stdout).toBe("KILL 137\\nTERM 143\\nINT 130\\ntimeout 143\\nraces 30\\n");
  expect(status).toEqual({ code: 0, signal: null, success: true });
});

test("loops leave time on a cpu to others", async ({ page }) => {
  const { stdout, status } = await page.evaluate(() => globalThis.shareBusyCpu());
  expect(stdout).toBe("program\\nunmount\\nsync\\ncaches\\n49999995000000\\n137\\n137\\n");
  expect(status).toEqual({ code: 0, signal: null, success: true });
});
''')
p="packages/lowland/src/guest/agent.test.ts"; s=open(p).read()
s=s.replace('''    await Promise.all(Array.from({ length: 8 }, () => guest.fs.stat("/tmp")));
''','''    await Promise.all(Array.from({ length: 8 }, () => guest.fs.stat("/tmp")));
    // These wait for work on every CPU.
    const { status } = await guest.run([
      "sh",
      "-c",
      "sync && echo 1 > /proc/sys/vm/drop_caches && umount /run",
    ]);
    assert.deepEqual(status, { success: true, code: 0, signal: null });
''')
t='test("powers off while'
s=s.replace(t,'''test("signals end a program that computes", { timeout: 30_000 }, async (t) => {
  const { guest, machine } = await boot_system();
  t.after(() => machine.close());
  for (const signal of ["SIGKILL", "SIGTERM", "SIGINT"] as const) {
    const program = await guest.exec([
      "awk",
      'BEGIN { print "computing"; fflush(); while (1) i++ }',
    ]);
    await program.stdout.getReader().read();
    await program.kill(signal);
    assert.deepEqual(await program.status, { success: false, code: null, signal });
  }
});

'''+t)
s=s.replace('test("answers while programs keep its only CPU busy", async () => {\n  const { guest, machine } = await boot_system();\n  try {','test("answers while programs keep its only CPU busy", { timeout: 30_000 }, async (t) => {\n  const { guest, machine } = await boot_system();\n  t.after(() => machine.close());\n  try {')
open(p,"w").write(s)
