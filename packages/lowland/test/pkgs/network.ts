// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { Artifact, BuildOptions } from "../../src/build/index.ts";
import { type NetworkDevice, networkDevice } from "../../src/devices/index.ts";
import {
  type DhcpServer,
  dhcpServer,
  ethernetNetwork,
  fetchToHttp,
  type HttpHandler,
  type IPv4Host,
  ipv4Host,
  type TcpConnection,
} from "../../src/network/index.ts";
import type { ChildProcess } from "../../src/guest/index.ts";
import { boot, type System } from "./guest.ts";

export interface Server extends System {
  /** This side of the network, as a page has it. */
  readonly router: IPv4Host;
  /** The guest's address on it. */
  readonly address: string;
  connect(port: number, options?: { signal?: AbortSignal }): Promise<TcpConnection>;
  /** Sends requests to a web server in the guest. */
  http(port: number): HttpHandler;
  /**
   * Starts a server and waits for it to listen on the port. Shows what it
   * wrote if the test fails.
   */
  serve(argv: readonly string[], port: number): Promise<ChildProcess>;
}

/** Boots a tree with a network card, on a network that only this test is on. */
export async function bootServer(
  t: TestContext,
  root: Artifact,
  options: BuildOptions,
  { cpus = 1 }: { cpus?: number } = {},
): Promise<Server> {
  const lan = ethernetNetwork();
  t.after(() => lan[Symbol.dispose]());
  const router = ipv4Host(lan, "192.0.2.1/24");
  t.after(() => router[Symbol.dispose]());
  const dhcp: DhcpServer = dhcpServer(router);
  t.after(() => dhcp[Symbol.dispose]());
  const nic: NetworkDevice = networkDevice(lan, { dhcp: true });
  const guest = await boot(t, root, options, { cpus, devices: [nic] });
  // Servers that start as root look for another user to run as.
  await guest.fs.mkdir("/etc", { recursive: true });
  await guest.fs.writeTextFile(
    "/etc/passwd",
    "root:x:0:0:root:/:/bin/sh\nnobody:x:65534:65534:nobody:/:/bin/false\n",
  );
  await guest.fs.writeTextFile("/etc/group", "root:x:0:\nnobody:x:65534:\nnogroup:x:65533:\n");
  await guest.fs.writeTextFile("/etc/hosts", "127.0.0.1 localhost\n");
  await guest.text(["ip", "link", "set", "lo", "up"]);
  const address = await dhcp.addressOf(nic, { signal: t.signal });
  const connect = (port: number, { signal = t.signal }: { signal?: AbortSignal } = {}) =>
    router.connect(address, { port, signal });
  return Object.assign(guest, {
    router,
    address,
    connect,
    http: (port: number) => fetchToHttp(({ signal }) => connect(port, { signal })),
    async serve(argv: readonly string[], port: number) {
      const child = await guest.spawn(argv, { stdio: ["null", "pipe", "pipe"] });
      const decoder = new TextDecoder();
      let log = "";
      const logged = [child.stdout, child.stderr].map(async (output) => {
        for await (const chunk of output) log += decoder.decode(chunk);
      });
      // The machine can stop first.
      const ended = Promise.allSettled(logged);
      t.after(() => {
        if (!t.passed) console.error(`${argv.join(" ")}:\n${log.slice(-4000)}`);
      });
      const { code } = (await Promise.race([guest.listening(port), child.status])) ?? {};
      if (code !== undefined) await ended;
      assert.equal(code, undefined, `${argv[0]} exited before it listened:\n${log}`);
      return child;
    },
  });
}

/**
 * Runs `client` for that many clients at once, each `rounds` times, and
 * returns the time that took. All of them have to be connected before any may
 * go on past `meet`, so the server really has them all at the same time.
 */
export async function crowd(
  clients: number,
  client: (id: number, meet: () => Promise<void>) => Promise<void>,
): Promise<number> {
  const start = performance.now();
  let waiting = 0;
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const meet = () => {
    if (++waiting === clients) resolve();
    return promise;
  };
  const results = await Promise.allSettled(
    Array.from({ length: clients }, (_, id) =>
      client(id, meet).catch((error) => {
        // Nobody else would get past the meeting point.
        reject(error);
        throw error;
      }),
    ),
  );
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  assert.equal(errors.length, 0, `${errors.length} of ${clients} clients failed: ${errors[0]}`);
  return performance.now() - start;
}

/** Reads a connection in pieces, for protocols that say how long each is. */
export function reader(connection: Pick<TcpConnection, "readable">) {
  const source = connection.readable.getReader();
  let buffer = new Uint8Array();
  const more = async () => {
    const { done, value } = await source.read();
    if (done) return false;
    const joined = new Uint8Array(buffer.length + value.length);
    joined.set(buffer);
    joined.set(value, buffer.length);
    buffer = joined;
    return true;
  };
  const take = (length: number) => {
    const bytes = buffer.slice(0, length);
    buffer = buffer.slice(length);
    return bytes;
  };
  return {
    async bytes(length: number) {
      while (buffer.length < length) assert.ok(await more(), "the connection ended early");
      return take(length);
    },
    /** A line, without its end. */
    async line() {
      for (;;) {
        const end = buffer.indexOf(10);
        if (end >= 0) return new TextDecoder().decode(take(end + 1)).replace(/\r?\n$/, "");
        assert.ok(await more(), "the connection ended early");
      }
    },
  };
}

export interface HttpAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array<ArrayBuffer>;
  readonly text: string;
}

/** An HTTP/1.1 client that keeps its connection, unlike `fetchToHttp()`. */
export async function httpClient(connection: TcpConnection) {
  const source = reader(connection);
  const writer = connection.writable.getWriter();
  return {
    async get(path: string, headers: Record<string, string> = {}): Promise<HttpAnswer> {
      const fields = Object.entries({ Host: "app.test", ...headers });
      const lines = fields.map(([name, value]) => `${name}: ${value}\r\n`).join("");
      await writer.write(new TextEncoder().encode(`GET ${path} HTTP/1.1\r\n${lines}\r\n`));
      const status = Number(/^HTTP\/1\.1 (\d+)/.exec(await source.line())?.[1]);
      const received = new Headers();
      for (let line; (line = await source.line()) !== "";) {
        const colon = line.indexOf(":");
        received.append(line.slice(0, colon), line.slice(colon + 1).trim());
      }
      let body = new Uint8Array();
      if (received.get("transfer-encoding") === "chunked") {
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        for (let size; (size = Number.parseInt(await source.line(), 16)) > 0;) {
          chunks.push(await source.bytes(size));
          await source.line();
        }
        await source.line();
        body = await new Blob(chunks).bytes();
      } else {
        // Without a length the body would last as long as the connection.
        const length = received.get("content-length");
        assert.ok(length !== null, `the answer has no length: ${status}`);
        body = await source.bytes(Number(length));
      }
      return { status, headers: received, body, text: new TextDecoder().decode(body) };
    },
    close: () => writer.close(),
  };
}
