// GuestPoller: readiness-driven I/O and child lifecycle for one session.
//
// Nonblocking host fds never park a lane in a blocking read or write. An
// operation tries its syscall first; on EAGAIN it waits for readiness on the
// session epoll fd, then tries again. Registrations are level
// triggered and EPOLLONESHOT: an event disarms its fd, and the poller arms
// it again only while an operation still waits, so a ready fd that nobody
// reads cannot spin the wait loop. Each registration carries a token that
// is never reused, so an event that races a cancel, or outlives the fd it
// was armed for, matches nothing and is dropped.
//
// Children: every spawn opens a pidfd before the poller can learn its pid
// from anywhere else. A pidfd turns readable when its process exits, which
// reaps tracked children (even ones that exited before registration, since
// readiness is level triggered); signals go through the pidfd too, so a
// signal can never hit a recycled pid. A SIGCHLD signalfd, itself read
// through the poller, drains everything else: waitid peeks zombies without
// reaping them, and a pid the poller does not know is reaped as an adopted
// orphan only once every spawn in flight has registered its pid.

import { E, EPOLL, SIG, SystemError } from "./abi.ts";
import type { GuestSession } from "./conn.ts";
import * as syscalls from "./syscalls.ts";
import type { GuestFd } from "./syscalls.ts";

/** The syscalls the poller composes; tests substitute a fake kernel. */
export type PollerSyscalls = Pick<
  typeof syscalls,
  | "read"
  | "write"
  | "kill"
  | "epoll_ctl"
  | "child_signals"
  | "wait_child"
  | "pidfd_open"
  | "pidfd_send_signal"
>;

/** A spawned process the poller reaps. `status` is waitid's raw si_code
 *  (`CLD.*`) and si_status. */
export interface TrackedChild {
  readonly pid: number;
  readonly status: Promise<{ code: number; status: number }>;
  kill(signal: number): Promise<void>;
}

const IN = 1;
const OUT = 2;

interface Waiter {
  dir: number;
  resolve(): void;
  reject(error: Error): void;
}

interface Registration {
  readonly fd: GuestFd;
  readonly token: number;
  waiters: Waiter[];
  ops: number; // operations in flight on this fd
  added: boolean; // EPOLL_CTL_ADD done
  armed: number; // directions armed in the kernel, as far as the poller knows
  seen: number; // events dispatched, to spot one that raced an epoll_ctl
  arming: boolean;
  idle: Promise<void>; // settles once no epoll_ctl is in flight
  cancelled: Error | null;
}

interface Child {
  readonly pid: number;
  readonly pidfd: GuestFd;
  readonly settle: (result: { code: number; status: number }) => void;
  readonly fail: (error: Error) => void;
  exited: boolean;
  kills: Set<Promise<void>>;
  watcher?: Promise<void>;
  reaping?: Promise<void>;
}

const SIGINFO_SIZE = 128;
const noop = () => {};

function is_errno(error: unknown, errno: number): boolean {
  return error instanceof SystemError && error.errno === errno;
}

function as_error(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export class GuestPoller {
  readonly #session: GuestSession;
  readonly #sys: PollerSyscalls;
  #closed: Error | null = null;

  #next_token = 1;
  #by_fd = new Map<GuestFd, Registration>();
  #by_token = new Map<number, Registration>();

  #signals?: Promise<void>;
  #children = new Map<number, Child>();
  #spawning = new Set<Promise<unknown>>();
  #drain_again = false;
  #draining = false;

  /** Side effect free: nothing touches the guest until the first operation
   *  that needs it. */
  constructor(session: GuestSession, sys: PollerSyscalls = syscalls) {
    this.#session = session;
    this.#sys = sys;
  }

  /** Read up to `capacity` bytes of a nonblocking fd, waiting for it to be
   *  readable; an empty result is EOF. */
  read(fd: GuestFd, capacity: number): Promise<Uint8Array> {
    return this.#io(fd, IN, () => this.#sys.read(fd, capacity));
  }

  /** Write to a nonblocking fd, waiting while it is full; returns the
   *  (possibly short) count accepted. */
  write(fd: GuestFd, data: Uint8Array): Promise<number> {
    return this.#io(fd, OUT, () => this.#sys.write(fd, data));
  }

  /** Rejects every operation waiting on `fd` and forgets it. Each settles
   *  only once no epoll_ctl for it is in flight, so after every operation
   *  has settled the fd can be closed safely. */
  cancel(fd: GuestFd): void {
    const registration = this.#by_fd.get(fd);
    if (!registration) return;
    this.#forget(registration, new DOMException("poller operation cancelled", "AbortError"));
  }

  /** Ends the poller with the session: rejects everything outstanding and
   *  every later call. Touches nothing in the guest. */
  close(error: Error): void {
    if (this.#closed) return;
    this.#closed = error;
    for (const registration of [...this.#by_fd.values()]) this.#forget(registration, error);
    for (const child of this.#children.values()) {
      child.exited = true;
      child.fail(error);
    }
    this.#children.clear();
  }

  /** Runs `start`, which spawns one process and returns its pid, and tracks
   *  that process until it is reaped. Every spawn of the session must go
   *  through here: a pid that appears any other way is reaped as an orphan. */
  async spawn(start: () => Promise<number>): Promise<TrackedChild> {
    this.#check();
    await (this.#signals ??= this.#watch_signals().catch((error: unknown) => {
      this.#signals = undefined;
      throw error;
    }));
    const registration = this.#register(start);
    this.#spawning.add(registration);
    try {
      return await registration;
    } finally {
      this.#spawning.delete(registration);
    }
  }

  // --- readiness ------------------------------------------------------------

  #check(): void {
    if (this.#closed) throw this.#closed;
  }

  async #io<T>(fd: GuestFd, dir: number, attempt: () => Promise<T>): Promise<T> {
    this.#check();
    const registration = this.#registration(fd);
    registration.ops++;
    try {
      for (;;) {
        if (registration.cancelled) throw registration.cancelled;
        try {
          return await attempt();
        } catch (error) {
          if (!is_errno(error, E.AGAIN)) throw error;
        }
        await this.#ready(registration, dir);
      }
    } finally {
      registration.ops--;
      await registration.idle;
      this.#tidy(registration);
    }
  }

  /** Waits until `fd` is readable without reading it. */
  async #readable(fd: GuestFd): Promise<void> {
    this.#check();
    const registration = this.#registration(fd);
    registration.ops++;
    try {
      await this.#ready(registration, IN);
    } finally {
      registration.ops--;
      await registration.idle;
      this.#tidy(registration);
    }
  }

  #registration(fd: GuestFd): Registration {
    let registration = this.#by_fd.get(fd);
    if (!registration) {
      registration = {
        fd,
        token: this.#next_token++,
        waiters: [],
        ops: 0,
        added: false,
        armed: 0,
        seen: 0,
        arming: false,
        idle: Promise.resolve(),
        cancelled: null,
      };
      this.#by_fd.set(fd, registration);
      this.#by_token.set(registration.token, registration);
    }
    return registration;
  }

  // An fd that never went to the kernel needs no cancel to be forgotten.
  #tidy(registration: Registration): void {
    if (registration.ops || registration.added || registration.arming) return;
    if (this.#by_fd.get(registration.fd) !== registration) return;
    this.#by_fd.delete(registration.fd);
    this.#by_token.delete(registration.token);
  }

  #forget(registration: Registration, error: Error): void {
    if (this.#by_fd.get(registration.fd) === registration) this.#by_fd.delete(registration.fd);
    this.#by_token.delete(registration.token);
    registration.cancelled = error;
    const waiters = registration.waiters;
    registration.waiters = [];
    for (const waiter of waiters) waiter.reject(error);
  }

  #ready(registration: Registration, dir: number): Promise<void> {
    if (registration.cancelled) return Promise.reject(registration.cancelled);
    return new Promise((resolve, reject) => {
      registration.waiters.push({ dir, resolve, reject });
      this.#arm(registration);
    });
  }

  #arm(registration: Registration): void {
    if (registration.arming) return; // the running loop sees the new waiter
    registration.arming = true;
    registration.idle = this.#arm_loop(registration);
  }

  // Never rejects. Every exit clears `arming` in the same tick as its last
  // look at the waiters, so a waiter added later starts a fresh loop.
  async #arm_loop(registration: Registration): Promise<void> {
    try {
      for (;;) {
        let want = 0;
        for (const waiter of registration.waiters) want |= waiter.dir;
        if (
          registration.cancelled ||
          this.#closed ||
          want === 0 ||
          (registration.armed & want) === want
        ) {
          registration.arming = false;
          return;
        }

        const events = (want & IN ? EPOLL.IN : 0) | (want & OUT ? EPOLL.OUT : 0) | EPOLL.ONESHOT;
        const seen = registration.seen;
        if (!registration.added) {
          try {
            await this.#sys.epoll_ctl(EPOLL.CTL_ADD, registration.fd, events, registration.token);
          } catch (error) {
            // Still registered from before a cancel: the same fd, used again.
            if (!is_errno(error, E.EXIST)) throw error;
            await this.#sys.epoll_ctl(EPOLL.CTL_MOD, registration.fd, events, registration.token);
          }
          registration.added = true;
        } else {
          await this.#sys.epoll_ctl(EPOLL.CTL_MOD, registration.fd, events, registration.token);
        }
        // An event dispatched meanwhile may have disarmed the fd before or
        // after this epoll_ctl took effect; assume the worst and arm again.
        registration.armed = registration.seen === seen ? want : 0;
      }
    } catch (error) {
      registration.arming = false;
      const waiters = registration.waiters;
      registration.waiters = [];
      for (const waiter of waiters) waiter.reject(as_error(error));
    }
  }

  /** A readiness event from the session connection. */
  dispatch(token: number, events: number): void {
    const registration = this.#by_token.get(token);
    if (!registration) return; // cancelled, or an fd long gone
    registration.seen++;
    registration.armed = 0; // EPOLLONESHOT
    const ready =
      (events & (EPOLL.IN | EPOLL.ERR | EPOLL.HUP) ? IN : 0) |
      (events & (EPOLL.OUT | EPOLL.ERR | EPOLL.HUP) ? OUT : 0);
    const waiting: Waiter[] = [];
    for (const waiter of registration.waiters) {
      if (waiter.dir & ready) waiter.resolve();
      else waiting.push(waiter);
    }
    registration.waiters = waiting;
    if (waiting.length) this.#arm(registration);
  }

  // --- children -------------------------------------------------------------

  async #watch_signals(): Promise<void> {
    const signals = await this.#sys.child_signals(this.#session);
    this.#check();
    void this.#signal_loop(signals);
  }

  // Never rejects. One read can return several coalesced SIGCHLDs, or one
  // standing for several exits; either way it means "drain".
  async #signal_loop(signals: GuestFd): Promise<void> {
    this.#drain(); // anything that exited before the signalfd existed
    while (!this.#closed) {
      try {
        const bytes = await this.read(signals, SIGINFO_SIZE * 16);
        if (bytes.byteLength === 0) return;
      } catch {
        return; // closed, or a broken signalfd: pidfds still reap our own
      }
      this.#drain();
    }
  }

  #drain(): void {
    this.#drain_again = true;
    if (this.#draining) return;
    this.#draining = true;
    void this.#drain_loop();
  }

  // Never rejects. Peeks zombies with WNOWAIT and reaps them one at a time.
  async #drain_loop(): Promise<void> {
    try {
      while (this.#drain_again && !this.#closed) {
        this.#drain_again = false;
        for (;;) {
          const zombie = await this.#sys.wait_child(this.#session);
          if (!zombie || this.#closed) break;
          let child = this.#children.get(zombie.pid);
          // It may be a spawn that has not registered yet: never reap a pid
          // before its spawn has a pidfd for it.
          if (!child && this.#spawning.size) {
            await Promise.allSettled([...this.#spawning]);
            child = this.#children.get(zombie.pid);
          }
          if (child) await this.#reap(child);
          else await this.#sys.wait_child(this.#session, zombie.pid);
        }
      }
    } catch {
      // The next SIGCHLD drains again; tracked children have their pidfds.
    } finally {
      this.#draining = false;
    }
  }

  async #register(start: () => Promise<number>): Promise<TrackedChild> {
    const pid = await start();
    let pidfd: GuestFd;
    try {
      pidfd = await this.#sys.pidfd_open(this.#session, pid);
    } catch (error) {
      // Still ours to signal: nothing reaps it while this spawn is pending.
      await this.#sys.kill(this.#session, pid, SIG.KILL).catch(noop);
      throw error;
    }
    this.#check();

    let settle!: Child["settle"];
    let fail!: Child["fail"];
    const status = new Promise<{ code: number; status: number }>((resolve, reject) => {
      settle = resolve;
      fail = reject;
    });
    status.catch(noop); // a status nobody awaits is no unhandled rejection

    const child: Child = { pid, pidfd, settle, fail, exited: false, kills: new Set() };
    this.#children.set(pid, child);
    child.watcher = this.#readable(pidfd).then(() => void this.#reap(child), noop);
    return { pid, status, kill: (signal) => this.#kill(child, signal) };
  }

  #reap(child: Child): Promise<void> {
    return (child.reaping ??= (async () => {
      try {
        const result = await this.#sys.wait_child(this.#session, child.pid);
        child.exited = true;
        if (result) child.settle({ code: result.code, status: result.status });
        else child.fail(new Error(`child ${child.pid} was reaped elsewhere`));
      } catch (error) {
        child.exited = true;
        child.fail(as_error(error));
      }
      // A new spawn may already have the recycled pid.
      if (this.#children.get(child.pid) === child) this.#children.delete(child.pid);
      if (this.#closed) return;
      this.cancel(child.pidfd);
      await child.watcher;
      await Promise.allSettled([...child.kills]);
      await child.pidfd.close().catch(noop);
    })());
  }

  async #kill(child: Child, signal: number): Promise<void> {
    this.#check();
    if (child.exited) return;
    const sent = this.#sys.pidfd_send_signal(child.pidfd, signal).catch((error: unknown) => {
      if (!is_errno(error, E.SRCH)) throw error; // exited, not yet reaped
    });
    child.kills.add(sent);
    try {
      await sent;
    } finally {
      child.kills.delete(sent);
    }
  }
}
