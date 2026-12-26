// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import type { Artifact, BuildOptions } from "../../src/build/index.ts";
import {
  createNetwork,
  guestFetchHandler,
  type NetworkAttachment,
  type TcpConnection,
  type TcpSession,
} from "../../src/network/index.ts";
import { boot, type Child, type System } from "./guest.ts";

export interface Server extends System {
  readonly network: NetworkAttachment;
  connect(port: number): Promise<TcpConnection>;
  /** Sends requests to a web server in the guest. */
  http(port: number): ReturnType<typeof guestFetchHandler>;
  /**
   * Starts a server and waits for it to listen on the port. Shows what it
   * wrote if the test fails.
   */
  serve(argv: readonly string[], port: number): Promise<Child>;
}

export interface ServerOptions {
  readonly cpus?: number;
  /** Servers outside the guest, by their port on 192.0.2.1. */
  readonly outside?: Readonly<Record<number, (session: TcpSession) => Promise<void>>>;
  /** Answers the guest's DNS questions. By default no name has an address. */
  readonly resolve?: (name: string) => string[];
}

/** Boots a tree with a network card, on a network that only this test is on. */
export async function boot_server(
  t: TestContext,
  root: Artifact,
  options: BuildOptions,
  { cpus = 1, outside = {}, resolve = () => [] }: ServerOptions = {},
): Promise<Server> {
  const lan = createNetwork({
    async connectTcp(session) {
      const server = outside[session.target.port];
      if (!server) throw new Error(`nothing listens on port ${session.target.port}`);
      await server(session);
    },
    resolveDns: async (name) => resolve(name),
  });
  t.after(() => lan.close());
  const guest = await boot(t, root, options, { cpus, network: lan });
  const network = guest.network!;
  // Servers that start as root look for another user to run as.
  await guest.fs.mkdir("/etc", { recursive: true });
  await guest.fs.writeTextFile(
    "/etc/passwd",
    "root:x:0:0:root:/:/bin/sh\nnobody:x:65534:65534:nobody:/:/bin/false\n",
  );
  await guest.fs.writeTextFile("/etc/group", "root:x:0:\nnobody:x:65534:\nnogroup:x:65533:\n");
  await guest.fs.writeTextFile("/etc/hosts", "127.0.0.1 localhost\n");
  await guest.text(["ip", "link", "set", "lo", "up"]);
  return {
    ...guest,
    network,
    connect: (port) => network.connect({ port, signal: t.signal }),
    http: (port) => guestFetchHandler(network, { port }),
    async serve(argv, port) {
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
  };
}

export interface Answer {
  /** The status line's code and text. 200 OK by default. */
  readonly status?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

/**
 * A web server for {@link ServerOptions.outside}. It keeps connections open for
 * a proxy to use again.
 */
export function http_server(answer: (request: { pathname: string; body: string }) => Answer) {
  return async (session: TcpSession) => {
    const source = reader(session);
    const writer = session.writable.getWriter();
    while (!(await source.ended())) {
      const [, target = "/", version] = (await source.line()).split(" ");
      const headers = await read_headers(source);
      const body = new TextDecoder().decode(
        await source.bytes(Number(headers.get("content-length") ?? 0)),
      );
      const reply = answer({ pathname: target.split("?", 1)[0]!, body });
      const content = new TextEncoder().encode(reply.body ?? "");
      const fields = { ...reply.headers, "Content-Length": content.length };
      const lines = Object.entries(fields).map(([name, value]) => `${name}: ${value}\r\n`);
      const head = `HTTP/1.1 ${reply.status ?? "200 OK"}\r\n${lines.join("")}\r\n`;
      await writer.write(new TextEncoder().encode(head));
      if (content.length) await writer.write(content);
      const connection = headers.get("connection")?.toLowerCase();
      if (connection === "close" || (version === "HTTP/1.0" && connection !== "keep-alive")) break;
    }
    await writer.close();
  };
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
    /** Whether the connection ended, once everything it sent is read. */
    async ended() {
      while (buffer.length === 0) if (!(await more())) return true;
      return false;
    },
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

async function read_headers(source: ReturnType<typeof reader>) {
  const headers = new Headers();
  for (let line; (line = await source.line()) !== "";) {
    const colon = line.indexOf(":");
    headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  return headers;
}

export interface HttpAnswer {
  readonly status: number;
  readonly headers: Headers;
  readonly body: Uint8Array<ArrayBuffer>;
  readonly text: string;
}

/** An HTTP/1.1 client that keeps its connection, unlike `guestFetchHandler()`. */
export async function http_client(connection: TcpConnection) {
  const source = reader(connection);
  const writer = connection.writable.getWriter();
  return {
    async get(path: string, headers: Record<string, string> = {}): Promise<HttpAnswer> {
      const fields = Object.entries({ Host: "app.test", ...headers });
      const lines = fields.map(([name, value]) => `${name}: ${value}\r\n`).join("");
      await writer.write(new TextEncoder().encode(`GET ${path} HTTP/1.1\r\n${lines}\r\n`));
      const status = Number(/^HTTP\/1\.1 (\d+)/.exec(await source.line())?.[1]);
      const received = await read_headers(source);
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
