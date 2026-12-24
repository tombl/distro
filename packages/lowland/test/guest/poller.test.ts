// SPDX-License-Identifier: MIT

// GuestPoller against a fake kernel: level-triggered EPOLLONESHOT epoll,
// nonblocking files, a process table with WNOWAIT peeks, pidfds and a
// SIGCHLD signalfd. The guest integration tests run it for real.
import assert from "node:assert/strict";
import test from "node:test";
import { E, EPOLL, SystemError } from "../../src/guest/abi.ts";
import type { GuestSession } from "../../src/guest/conn.ts";
import { GuestPoller, type PollerSyscalls } from "../../src/guest/poller.ts";
import type { GuestFd } from "../../src/guest/syscalls.ts";

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 1));
async function settle() {
  for (let i = 0; i < 20; i++) await tick();
}

class FakeFile {
  readonly fd: number;
  data: Uint8Array[] = [];
  writable = false;
  signals = 0;
  pid?: number;
  closed = 0;
  readonly kernel: Kernel;
  constructor(kernel: Kernel, fd: number) {
    this.kernel = kernel;
    this.fd = fd;
  }
  get readable(): boolean {
    if (this.pid !== undefined) return this.kernel.procs.get(this.pid)?.zombie ?? true;
    return this.data.length > 0 || this.signals > 0;
  }
  push(bytes: Uint8Array) {
    this.data.push(bytes);
    this.kernel.poke();
  }
  async close() {
    this.closed++;
  }
}

class Kernel {
  next_fd = 3;
  events = 0;
  ctls: { op: number; fd: number; events: number; token: number }[] = [];
  interest = new Map<FakeFile, { events: number; token: number }>();
  procs = new Map<number, { zombie: boolean; code: number; status: number }>();
  reaped: number[] = [];
  signalled: { pid: number; signal: number }[] = [];
  signalfd?: FakeFile;
  dispatch!: (token: number, events: number) => void;

  file(): FakeFile {
    return new FakeFile(this, this.next_fd++);
  }
  poke() {
    queueMicrotask(() => {
      for (const [file, entry] of this.interest) {
        const events =
          (entry.events & EPOLL.IN && file.readable ? EPOLL.IN : 0) |
          (entry.events & EPOLL.OUT && file.writable ? EPOLL.OUT : 0);
        if (!events) continue;
        if (entry.events & EPOLL.ONESHOT) entry.events = EPOLL.ONESHOT;
        this.events++;
        this.dispatch(entry.token, events);
      }
    });
  }
  spawn(pid: number) {
    this.procs.set(pid, { zombie: false, code: 0, status: 0 });
  }
  exit(pid: number, code: number, status: number) {
    this.procs.set(pid, { zombie: true, code, status });
    if (this.signalfd) this.signalfd.signals++;
    this.poke();
  }

  sys: PollerSyscalls = {
    read: async (fd, capacity) => {
      await tick();
      const file = fd as unknown as FakeFile;
      if (file.signals) {
        const n = Math.min(file.signals, Math.floor(capacity / 128));
        file.signals -= n;
        return new Uint8Array(n * 128);
      }
      const chunk = file.data.shift();
      if (!chunk) throw new SystemError(E.AGAIN);
      return chunk;
    },
    write: async (fd, data) => {
      await tick();
      if (!(fd as unknown as FakeFile).writable) throw new SystemError(E.AGAIN);
      return data.byteLength;
    },
    kill: async () => {},
    epoll_ctl: async (op, fd, events, token) => {
      await tick();
      const file = fd as unknown as FakeFile;
      this.ctls.push({ op, fd: file.fd, events, token });
      if (op === EPOLL.CTL_ADD) {
        if (this.interest.has(file)) throw new SystemError(E.EXIST);
        this.interest.set(file, { events, token });
      } else if (op === EPOLL.CTL_MOD) {
        if (!this.interest.has(file)) throw new SystemError(E.NOENT);
        this.interest.set(file, { events, token });
      } else {
        this.interest.delete(file);
      }
      this.poke();
    },
    child_signals: async () => {
      await tick();
      this.signalfd = this.file();
      return this.signalfd as unknown as GuestFd;
    },
    wait_child: async (_session, pid) => {
      await tick();
      if (pid === undefined) {
        for (const [pid, proc] of this.procs) {
          if (proc.zombie) return { pid, code: proc.code, status: proc.status };
        }
        return null;
      }
      const proc = this.procs.get(pid);
      if (!proc) return null;
      assert.ok(proc.zombie, "a consuming wait only ever meets a zombie");
      this.procs.delete(pid);
      this.reaped.push(pid);
      this.poke();
      return { pid, code: proc.code, status: proc.status };
    },
    pidfd_open: async (_session, pid) => {
      await tick();
      assert.ok(this.procs.has(pid), "pidfd_open before the pid is reaped");
      const file = this.file();
      file.pid = pid;
      return file as unknown as GuestFd;
    },
    pidfd_send_signal: async (fd, signal) => {
      await tick();
      const pid = (fd as unknown as FakeFile).pid!;
      const proc = this.procs.get(pid);
      if (!proc || proc.zombie) throw new SystemError(E.SRCH);
      this.signalled.push({ pid, signal });
    },
  };
}

function setup() {
  const kernel = new Kernel();
  const poller = new GuestPoller({} as GuestSession, kernel.sys);
  kernel.dispatch = (token, events) => poller.dispatch(token, events);
  return { kernel, poller };
}

const unhandled: unknown[] = [];
process.on("unhandledRejection", (error) => unhandled.push(error));
test.afterEach(async () => {
  await settle();
  assert.deepEqual(unhandled, []);
});

test("only blocked reads register for readiness", async () => {
  const { kernel, poller } = setup();
  const file = kernel.file();
  const fd = file as unknown as GuestFd;
  assert.equal(kernel.ctls.length, 0);

  file.push(new Uint8Array([1]));
  assert.deepEqual(await poller.read(fd, 16), new Uint8Array([1]));
  assert.equal(kernel.ctls.length, 0, "a ready fd needs no epoll");

  const pending = poller.read(fd, 16);
  await settle();
  file.push(new Uint8Array([2]));
  assert.deepEqual(await pending, new Uint8Array([2]));
  const second = poller.read(fd, 16);
  await settle();
  file.push(new Uint8Array([3]));
  assert.deepEqual(await second, new Uint8Array([3]));
  assert.equal(kernel.events, 2);
});

test("a read and a write wait on one fd at once, and readiness never spins", async () => {
  const { kernel, poller } = setup();
  const file = kernel.file();
  const fd = file as unknown as GuestFd;
  const reading = poller.read(fd, 16);
  const writing = poller.write(fd, new Uint8Array(5));
  await settle();
  file.push(new Uint8Array([7]));
  assert.deepEqual(await reading, new Uint8Array([7]));
  file.data.push(new Uint8Array([8])); // readable again, with nobody reading
  kernel.poke();
  await settle();
  const events = kernel.events;
  await settle();
  assert.equal(kernel.events, events, "a disarmed fd does not wake the loop");
  file.writable = true;
  kernel.poke();
  assert.equal(await writing, 5);
  assert.equal(kernel.ctls[0]!.op, EPOLL.CTL_ADD);
  assert.ok(kernel.ctls.every((ctl) => ctl.events & EPOLL.ONESHOT));
});

test("cancel rejects waiters and drops the stale event", async () => {
  const { kernel, poller } = setup();
  const file = kernel.file();
  const fd = file as unknown as GuestFd;
  const pending = poller.read(fd, 16);
  await settle();
  poller.cancel(fd);
  await assert.rejects(pending, { name: "AbortError" });
  file.push(new Uint8Array([1])); // the stale registration fires; nothing matches
  await settle();
  // The fd works again after a cancel: the stale registration is reused.
  assert.deepEqual(await poller.read(fd, 16), new Uint8Array([1]));
  const again = poller.read(fd, 16);
  await settle();
  file.push(new Uint8Array([2]));
  assert.deepEqual(await again, new Uint8Array([2]));
});

test("a child that exits at once is reaped once, through its pidfd", async () => {
  const { kernel, poller } = setup();
  const child = await poller.spawn(async () => {
    kernel.spawn(10);
    kernel.exit(10, 1, 3);
    return 10;
  });
  assert.equal(child.pid, 10);
  assert.deepEqual(await child.status, { code: 1, status: 3 });
  await settle();
  assert.deepEqual(kernel.reaped, [10]);
  await child.kill(9); // no-op once exited
  assert.deepEqual(kernel.signalled, []);
});

test("kill signals through the pidfd", async () => {
  const { kernel, poller } = setup();
  const child = await poller.spawn(async () => (kernel.spawn(11), 11));
  await child.kill(15);
  assert.deepEqual(kernel.signalled, [{ pid: 11, signal: 15 }]);
  kernel.exit(11, 2, 15);
  assert.deepEqual(await child.status, { code: 2, status: 15 });
});

test("coalesced SIGCHLDs drain every orphan", async () => {
  const { kernel, poller } = setup();
  const child = await poller.spawn(async () => (kernel.spawn(20), 20));
  kernel.spawn(30);
  kernel.spawn(31);
  kernel.procs.set(30, { zombie: true, code: 1, status: 0 });
  kernel.procs.set(31, { zombie: true, code: 1, status: 0 });
  kernel.signalfd!.signals++; // one signal for two exits
  kernel.poke();
  await settle();
  assert.deepEqual(kernel.reaped.sort(), [30, 31]);
  kernel.exit(20, 1, 0);
  assert.deepEqual(await child.status, { code: 1, status: 0 });
});

test("a pid is not reaped before its spawn registers it", async () => {
  const { kernel, poller } = setup();
  await poller.spawn(async () => (kernel.spawn(1), 1)); // starts the signalfd
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const spawning = poller.spawn(async () => {
    kernel.spawn(40);
    kernel.exit(40, 1, 7);
    await gate; // the SIGCHLD lands before the spawn reply
    return 40;
  });
  await settle();
  assert.deepEqual(kernel.reaped, []);
  release();
  const child = await spawning;
  assert.deepEqual(await child.status, { code: 1, status: 7 });
  await settle();
  assert.deepEqual(kernel.reaped, [40]);
});

test("close rejects everything outstanding without unhandled rejections", async () => {
  const { kernel, poller } = setup();
  const fd = kernel.file() as unknown as GuestFd;
  const pending = poller.read(fd, 16);
  const child = await poller.spawn(async () => (kernel.spawn(50), 50));
  void (await poller.spawn(async () => (kernel.spawn(51), 51))); // status never awaited
  await settle();
  const error = new Error("guest session closed");
  poller.close(error);
  await assert.rejects(pending, error);
  await assert.rejects(child.status, error);
  await assert.rejects(child.kill(9), error);
  await assert.rejects(poller.read(fd, 1), error);
});
