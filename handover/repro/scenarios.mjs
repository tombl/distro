// Runs each case in a fresh machine, from Node or a page. A case that has not
// ended after `limit` ms counts as hung.
const decoder = new TextDecoder();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PTY = `
import os, pty, subprocess, sys, time, select, re
m, s = pty.openpty()
p = subprocess.Popen(["setsid", "-c", "bash", "--norc", "-i"], stdin=s, stdout=s, stderr=s, close_fds=True)
os.close(s)
seen = b""
def until(what, limit):
    global seen
    end = time.time() + limit
    while what not in seen:
        r, _, _ = select.select([m], [], [], max(0, end - time.time()))
        if not r: return False
        seen += os.read(m, 4096)
    return True
os.write(m, b"echo rea''dy\\n"); assert until(b"\\r\\nready", 10), seen
os.write(m, b"busy\\n"); time.sleep(0.7)
t = time.time()
os.write(m, b"\\x03")
os.write(m, b"echo stat''us=$?\\n")
ok = until(b"\\r\\nstatus=130", 8)
print("ctrl-c", "ok" if ok else "NOT INTERRUPTED", round((time.time() - t) * 1000), "ms", flush=True)
os._exit(0 if ok else 1)
`;
const PY = `
import subprocess, time
t = time.time()
try:
    subprocess.run(["busy"], timeout=2); print("returned")
except subprocess.TimeoutExpired:
    print("TimeoutExpired after %.2f s" % (time.time() - t), flush=True)
`;

const ms = "$(($(date +%s%3N 2>/dev/null || echo 0)))";
export const cases = {
  "kill -9, 2 cpus": { sh: "busy & sleep 0.5; kill -9 $!; wait $!; echo $?", want: /^137$/m },
  "kill -9, 1 cpu": { cpus: 1, sh: "busy & sleep 0.5; kill -9 $!; wait $!; echo $?", want: /^137$/m },
  "kill -TERM, 2 cpus": { sh: "busy & sleep 0.5; kill $!; wait $!; echo $?", want: /^143$/m },
  "kill -ABRT, 2 cpus": { sh: "busy & sleep 0.5; kill -ABRT $!; wait $!; echo $?", want: /^134$/m },
  "Ctrl-C in bash, 2 cpus": { argv: ["python3", "-c", PTY], want: /ctrl-c ok/, limit: 40000 },
  "timeout 2 busy": { sh: "timeout 2 busy; echo $?", want: /^143$/m },
  "subprocess.run(timeout=2)": { argv: ["python3", "-c", PY], want: /TimeoutExpired after 2/, limit: 30000 },
  "2 loops on 2 cpus": {
    sh: "busy & a=$!; busy & b=$!; sleep 0.5; ls / >/dev/null; sync; echo listed; kill -9 $a $b; wait $a; echo $?; wait $b; echo $?",
    want: /listed\n137\n137/,
  },
  "2 threads take turns, 2 cpus": { sh: "busy turns 2 20", want: /20 rounds/ },
  "3 threads take turns, 2 cpus": { sh: "busy turns 3 20", want: /20 rounds/ },
  "2 threads take turns, 1 cpu": { cpus: 1, sh: "busy turns 2 20", want: /20 rounds/ },
  "2 threads take turns, 4 cpus": { cpus: 4, sh: "busy turns 2 20", want: /20 rounds/ },
  "OCaml-like domain, 1 cpu": { cpus: 1, sh: "busy domain 20", want: /domain, 20/ },
  "OCaml-like domain, 2 cpus": { sh: "busy domain 20", want: /domain, 20/ },
  "OCaml-like domain, 4 cpus": { cpus: 4, sh: "busy domain 20", want: /domain, 20/ },
  "fresh pairs": { sh: "for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16; do busy pair 1; done", want: /all/, limit: 58000 },
  "single fresh": { sh: "for i in 1 2 3 4; do busy single; done", want: /all/, limit: 58000 },
  "original pairs": { sh: "for i in 1 2 3 4 5 6; do busy pair0; done", want: /all/, limit: 58000 },
  "few fresh": { sh: "for i in 1 2 3 4; do busy pair 1; done", want: /all/, limit: 58000 },
  "pair of computing threads": { sh: "busy pair 8", want: /all/, limit: 50000 },
  "spin for a flag, 1 cpu": { cpus: 1, sh: "busy flag", want: /flag after/ },
  "kill -9 of spinning threads": { sh: "busy turns 2 1000000000 & sleep 0.5; kill -9 $!; wait $!; echo $?", want: /^137$/m },
  // WebKit before 27.3 may crash the page if a memory grows while a worker with instances is destroyed.
  "memory grows as killed end": { cpus: 4, limit: 58000, sh: "mkdir -p /tmp/t; mount -t tmpfs -o size=1500m t /tmp/t; for i in $(seq 10); do p=; for j in 1 2 3 4 5 6; do busy count ${j}00000000 & p=\"$p $!\"; done; sleep 0.15; kill -9 $p; for k in 1 2 3 4; do dd if=/dev/zero of=/tmp/t/$i.$k bs=1M count=12 2>/dev/null; sleep 0.1; done; done; wait 2>/dev/null; du -sm /tmp/t; echo finished", want: /finished/ },
  // Expected to stay limits: a handler and a stop wait for a system call.
  "LIMIT handler runs": { sh: "busy handler & sleep 0.5; kill $!; sleep 1; kill -0 $! && echo still-running; kill -9 $!; wait $!; echo $?", want: /still-running\n137/ },
  "LIMIT SIGSTOP": { sh: "busy & sleep 0.5; kill -STOP $!; sleep 1; cut -d' ' -f3 /proc/$!/stat; kill -9 $!; wait $!; echo $?", want: /^R\n137/m },
};

export function disk(blockDevice, bytes, writable) {
  return blockDevice({
    capacity: bytes.byteLength,
    read(offset, target) {
      const source = bytes.subarray(offset, offset + target.byteLength);
      target.set(source);
      return source.byteLength;
    },
    ...(writable && {
      write(offset, data) { bytes.set(data, offset); return data.byteLength; },
      flush() {},
    }),
  });
}

async function boot(api, cpus, device) {
  const guest = api.guestAgent();
  const machine = await api.bootMachine({ cpus, plugins: [guest, device] });
  return { guest, machine };
}
const race = (promise, limit) =>
  Promise.race([promise.catch((e) => ({ error: String(e) })), sleep(limit).then(() => "HUNG")]);

export async function run(api, name) {
  if (name === "files survive") return survive(api);
  const { cpus = 2, sh, argv = ["sh", "-c", sh], want, limit = Number(globalThis.process?.env.LIMIT ?? 15000) } = cases[name];
  const { guest, machine } = await boot(api, cpus, disk(api.blockDevice, api.erofs));
  const start = performance.now();
  const result = await race(guest.run(argv), limit);
  const took = Math.round(performance.now() - start);
  const text = result.stdout ? decoder.decode(result.stdout) + decoder.decode(result.stderr) : String(result.error ?? result);
  const close = performance.now();
  machine.close();
  const closed = await race(machine.closed.then(() => "closed"), 5000);
  return { name, ok: want.test(text), took, text: text.trim().replaceAll("\n", " | ").slice(0, 1500), closed: closed === "HUNG" ? closed : Math.round(performance.now() - close) };
}

async function survive(api) {
  const bytes = new Uint8Array(api.ext4);
  let first = await boot(api, 2, disk(api.blockDevice, bytes, true));
  const start = performance.now();
  // Loops on both cpus, then a file, a kill, and an orderly power-off.
  const script = `busy & a=$!; busy & b=$!; sleep 0.5; for i in 1 2 3 4 5; do dd if=/dev/zero bs=64k count=4 2>/dev/null | tr '\\0' $i > /kept$i; done
    kill -9 $a $b; sync; poweroff -f`;
  void first.guest.run(["sh", "-c", script]).catch(() => {});
  const ended = await race(first.machine.closed.then(() => "off"), 15000);
  const took = Math.round(performance.now() - start);
  first.machine.close();
  await race(first.machine.closed, 5000);
  const second = await boot(api, 2, disk(api.blockDevice, bytes, true));
  const check = await race(second.guest.run(["sh", "-c", "cat /kept* | wc -c; grep -c 5 /kept5"]), 10000);
  second.machine.close();
  const text = `${JSON.stringify(ended)} | ${check.stdout ? decoder.decode(check.stdout).trim().replaceAll("\n", " | ") : check}`;
  return { name: "files survive", ok: ended === "off" && /1310720 \| 1$/.test(text), took, text };
}
const diagnostic = /pairs$|fresh$|^pair of/;
export const names = [...Object.keys(cases).filter((n) => !diagnostic.test(n)), "files survive"];
