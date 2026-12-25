// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox } from "../../index.ts";

test("sh is a complete POSIX shell", async (t) => {
  const { options } = await fixture(t);
  // One CPU, which the scheduling test needs.
  const guest = await boot(t, busybox(), options);

  /** Runs a script without -e, and returns its output and how it ended. */
  async function run(script: string) {
    const { status, stdout, stderr } = await guest.run(["sh", "-c", script], { cwd: "/tmp" });
    const decoder = new TextDecoder();
    return { out: decoder.decode(stdout), err: decoder.decode(stderr), code: status.code };
  }
  const out = async (script: string) => (await run(script)).out;
  const code = async (script: string) => (await run(script)).code;

  await t.test("it is ash", async () => {
    assert.equal(await guest.fs.readLink("/bin/sh"), "busybox");
    assert.match(await out("set -o"), /^pipefail/m);
  });

  await t.test("set -u stops at an unset variable", async () => {
    const result = await run('set -u; x=1; echo "$x"; echo "$unset_var"; echo after');
    assert.notEqual(result.code, 0);
    assert.equal(result.out, "1\n");
    assert.match(result.err, /unset_var/);
    assert.equal(await out('set -u; echo "${unset_var-default}"'), "default\n");
  });

  await t.test("set -e stops at a failure, but not at a condition", async () => {
    const result = await run(`
      set -e
      i=0
      while [ "$i" -lt 3 ]; do i=$((i + 1)); done
      until [ "$i" -eq 0 ]; do i=$((i - 1)); done
      if false; then :; fi
      false || :
      echo "loop-done $i"
      false
      echo unreachable
    `);
    assert.deepEqual(result, { out: "loop-done 0\n", err: "", code: 1 });
  });

  await t.test("pipelines pass data and the last status", async () => {
    assert.equal(await out("printf 'b\\na\\nc\\n' | sort | head -n 1"), "a\n");
    assert.equal(await code("false | true"), 0);
    assert.equal(await code("set -o pipefail; false | true"), 1);
    assert.equal(
      await out('echo piped | while read -r line; do echo "got $line"; done'),
      "got piped\n",
    );
  });

  await t.test("command substitution nests and sees the parent's functions", async () => {
    const greet = 'greet() { echo "hello $1"; }; name=world;';
    assert.equal(await out(`${greet} echo "$(greet "$name")"`), "hello world\n");
    assert.equal(
      await out(`${greet} echo "$(greet "$(greet "$(greet nested)")")"`),
      "hello hello hello nested\n",
    );
    assert.equal(await out("echo `echo backquote`"), "backquote\n");
    assert.equal(await out("echo $(exit 3; echo no)"), "\n");
    assert.equal(await code("x=$(exit 3)"), 3);
  });

  await t.test("a subshell cannot change its parent", async () => {
    assert.equal(
      await out('var=parent; (var=child; cd /; echo "$var"); echo "$var $PWD"'),
      "child\nparent /tmp\n",
    );
    assert.equal(await code("(exit 7)"), 7);
    const failed = await run('var=parent; out=$(set -u; echo "$missing"; echo no) || echo "$var"');
    assert.equal(failed.out, "parent\n");
  });

  await t.test("a subshell has room to recurse", async () => {
    const depth = 'depth() { [ "$1" -eq 0 ] && { echo bottom; return; }; depth $(($1 - 1)); }';
    assert.equal(await out(`${depth}; echo "$(depth 1000)"`), "bottom\n");
  });

  await t.test("background jobs report their status to wait", async () => {
    assert.equal(
      await out(`
        (sleep 1; echo slept) & slow=$!
        (exit 5) & fast=$!
        wait "$fast"; echo $?
        wait "$slow"; echo $?
        sleep 30 & kill $!; wait $!; echo $?
      `),
      "5\nslept\n0\n143\n",
    );
    assert.equal(
      await out('for i in 1 2 3; do echo "$i" > "job$i" & done; wait; cat job1 job2 job3'),
      "1\n2\n3\n",
    );
  });

  // It makes no system calls of its own, and there is only one CPU.
  await t.test("a loop of builtins shares the CPU and can be killed", async () => {
    assert.equal(await out("grep -c '^processor' /proc/cpuinfo"), "1\n");
    assert.equal(
      await out(`
        sh -c 'while :; do :; done' & spinner=$!
        sh -c 'echo ran > progress'
        sleep .2
        cat progress
        kill -KILL "$spinner"; wait "$spinner"; echo $?
      `),
      "ran\n137\n",
    );
  });

  await t.test("traps run, and subshells reset them", async () => {
    assert.equal(await out('trap "echo bye" EXIT; echo hi'), "hi\nbye\n");
    assert.equal(await out('trap "echo bye" EXIT; (echo sub)'), "sub\nbye\n");
    assert.equal(await out('(trap "echo sub-bye" EXIT; echo sub)'), "sub\nsub-bye\n");
    assert.equal(await out('trap "echo usr1" USR1; kill -USR1 $$; echo after'), "usr1\nafter\n");
    assert.equal(await out('trap "echo err" ERR; false; echo after'), "err\nafter\n");
    assert.equal(
      await out("trap 'echo trapped' USR2; echo \"$(trap)\""),
      "trap -- 'echo trapped' USR2\n",
    );
  });

  await t.test("here-documents expand, or not, at any size", async () => {
    assert.equal(await out("name=world; cat <<EOF\nexpanded $name\nEOF"), "expanded world\n");
    assert.equal(await out("cat <<'EOF'\nliteral $name\nEOF"), "literal $name\n");
    // Larger than a pipe's buffer.
    const big = `big=$(awk 'BEGIN { for (i = 0; i < 2000; i++) print "line " i }')`;
    assert.equal(await out(`${big}\nwc -l <<EOF\n$big\nEOF`), "2000\n");
  });

  await t.test("exec redirections last, and children inherit them", async () => {
    assert.equal(
      await out(`
        exec 3> fd3
        echo first >&3
        (echo second >&3)
        sh -c 'echo third >&3'
        exec 3>&-
        cat fd3
        exec 4< fd3
        read -r line <&4
        echo "$line"
        exec 4<&-
        { echo closed >&4; } 2> /dev/null || echo refused
      `),
      "first\nsecond\nthird\nfirst\nrefused\n",
    );
  });

  await t.test("children get their own $RANDOM", async () => {
    const values = (await out("echo $(echo $RANDOM) $(echo $RANDOM) $(echo $RANDOM)")).split(" ");
    assert.equal(values.length, 3);
    assert.ok(new Set(values.map(Number)).size > 1, values.join());
  });
});
