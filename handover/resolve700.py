import re
p = "packages/lowland/src/guest/agent.test.ts"
s = open(p).read()
i, j = s.index("<<<<<<< HEAD"), s.index(">>>>>>> ")
j = s.index("\n", j) + 1
s = s[:i] + '''test("answers while programs keep its only CPU busy", async () => {
  const { guest, machine } = await boot_system();
''' + s[j:]
s = s.rstrip("\n") + '''

test("powers off while a program that ignores SIGTERM computes", { timeout: 30_000 }, async (t) => {
  const { guest, machine } = await boot_system();
  t.after(() => machine.close());
  const program = await guest.exec([
    "sh",
    "-c",
    `trap "" TERM; exec awk 'BEGIN { print "computing"; fflush(); while (1) i++ }'`,
  ]);
  await program.stdout.getReader().read();
  await guest.exec(["poweroff"]);
  await machine.closed;
});
'''
open(p, "w").write(s)
