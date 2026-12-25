// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { Screen } from "../../../../test/guest/screen.ts";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { bash, busybox, git, lib, starship } from "../../index.ts";

// Without styles, so that the output is only text.
const CONFIG = `
add_newline = false
command_timeout = 30000
scan_timeout = 30000
format = """
$username$hostname$directory$git_branch$git_commit$git_metrics$git_status\\
$env_var$custom$cmd_duration$character"""

[username]
show_always = true
format = "$user@"
[hostname]
ssh_only = false
format = "$hostname:"
[directory]
format = "$path "
[git_branch]
format = "$branch "
[git_commit]
only_detached = false
tag_disabled = false
tag_symbol = " "
format = "$hash$tag "
[git_metrics]
disabled = false
format = "+$added -$deleted "
[git_status]
ahead = "ahead \${count} "
modified = "modified \${count} "
untracked = "untracked \${count} "
format = "$all_status$ahead_behind"
[env_var.PLACE]
format = "in $env_value "
[custom.count]
command = "ls | wc -l"
when = "test -f tracked"
format = "files $output "
[cmd_duration]
format = "took $duration "
[character]
format = "$symbol "
success_symbol = "ok"
error_symbol = "failed"
`;

test("starship draws a prompt", async (t) => {
  const { options } = await fixture(t);
  const root = lib.install(busybox(), bash(), git(), starship());
  const guest = await boot(t, root, options, { cpus: 2 });
  assert.match(await guest.text(["starship", "--version"]), /^starship 1\.28\.1\n/);

  // Everything is in a pack, and the branch is one commit ahead of another.
  await guest.sh(`
    mkdir -p /etc home/.config
    echo 'tester:x:0:0:Tester:/tmp/home:/bin/sh' > /etc/passwd
    hostname lowland
    git init -q -b main repo && cd repo
    git config user.name Test && git config user.email test@example.com
    printf 'one\\ntwo\\n' > tracked
    git add . && git commit -qm first
    git checkout -q -b feature --track main
    echo three >> tracked && git commit -qam second
    git tag packed && git gc -q && git pack-refs --all
    git commit-graph write --reachable
    test ! -e .git/refs/heads/feature
    test -z "$(find .git/objects/?? -type f)"
    printf 'one\\n2\\nthree\\nfour\\n' > tracked
    touch new
  `);
  await guest.fs.writeTextFile("/tmp/home/.config/starship.toml", CONFIG);
  const hash = (await guest.sh("git -C repo rev-parse --short=7 HEAD")).trim();
  const env = { HOME: "/tmp/home", PLACE: "a test", TERM: "xterm" };
  const status = "+2 -1 modified 1 untracked 1 ahead 1";
  const line = `tester@lowland:repo feature ${hash} packed ${status} in a test files 2`;

  await t.test("from a repository, the environment and a command", async () => {
    const prompt = async (...args: string[]) => {
      const argv = ["starship", "prompt", ...args];
      const { stdout, stderr } = await guest.run(argv, { cwd: "/tmp/repo", env });
      assert.equal(new TextDecoder().decode(stderr), "");
      return new TextDecoder().decode(stdout);
    };
    assert.equal(await prompt(), `${line} ok `);
    assert.equal(await prompt("--status=1", "--cmd-duration=3000"), `${line} took 3s failed `);
  });

  await t.test("in bash", async () => {
    assert.match(
      await guest.text(["starship", "init", "bash"]),
      /starship init bash --print-full-init/,
    );
    await guest.fs.writeTextFile("/tmp/home/.bashrc", 'eval "$(starship init bash)"\n');
    const child = await guest.spawn(["bash", "--noprofile", "-i"], {
      cwd: "/tmp/repo",
      env,
      terminal: { rows: 24, columns: 200 },
    });
    const screen = new Screen(child);
    const pattern = line.replace("+", "\\+");
    await screen.expect(new RegExp(`${pattern} ok $`));
    await screen.type("false\n");
    await screen.expect(new RegExp(`${pattern} failed $`));
    await screen.type("exit 0\n");
    assert.equal((await child.status).code, 0);
    await screen.ended;
  });
});
