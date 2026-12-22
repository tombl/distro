// SPDX-License-Identifier: MIT

import { createSocket } from "node:dgram";
import { once } from "node:events";
import { createConnection, type Socket } from "node:net";
import { Writable } from "node:stream";
import type { TcpHandler, UdpHandler } from "../network/index.ts";

/**
 * @internal The bytes a socket receives, ending at the remote FIN while the
 * socket stays open for writing. Node's own `Duplex.toWeb()` waits for both
 * directions to close before Node 24.20 and 26.7.
 */
export function socket_readable(socket: Socket): ReadableStream<Uint8Array> {
  // Set once the stream is closed, errored, or cancelled, after which the
  // socket's remaining events must not touch it.
  let done = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const finish = (error?: Error) => {
          if (done) return;
          done = true;
          if (error) controller.error(error);
          else controller.close();
        };
        socket.on("data", (chunk: Buffer) => {
          if (done) return;
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
          if ((controller.desiredSize ?? 0) <= 0) socket.pause();
        });
        socket.once("end", () => finish());
        socket.once("error", (error) => finish(error));
        socket.once("close", () => finish());
      },
      pull() {
        socket.resume();
      },
      cancel() {
        done = true;
        socket.destroy();
      },
    },
    { highWaterMark: 64 * 1024, size: (chunk) => chunk.byteLength },
  );
}

/** Options for `nodeTcpProxy()` and `nodeUdpProxy()`. */
export interface NodeProxyOptions {
  /**
   * A virtual IPv4 address that stands for the host itself: sessions to it
   * go to `127.0.0.1` instead. Without it, every destination is used as is.
   */
  loopback?: string;
}

function destination(hostname: string, options: NodeProxyOptions | undefined) {
  return options?.loopback !== undefined && hostname === options.loopback ? "127.0.0.1" : hostname;
}

/**
 * Proxies TCP sessions through the host's sockets, to the session's
 * original destination. A client reaches whatever this process can.
 *
 * The host connection opens before the session's streams are touched, so the
 * client sees a refusal if the destination refuses the connection. Each direction closes on
 * its own, so a client that half-closes, like an HTTP client that shuts down
 * its write side and waits for the reply, still gets the reply, and a peer
 * that finishes sending first still gets the rest of what the client sends.
 * The session's signal destroys the host socket whenever it aborts.
 *
 * @example
 * ```ts
 * import { nodeTcpProxy } from "lowland/node";
 *
 * host.forwardTcp(nodeTcpProxy({ loopback: "192.0.2.1" }));
 * ```
 */
export function nodeTcpProxy(options?: NodeProxyOptions): TcpHandler {
  return async (session) => {
    session.signal.throwIfAborted();
    // Half-open, so a peer that finishes sending still gets the rest of
    // what the client sends.
    const socket = createConnection({
      host: destination(session.target.hostname, options),
      port: session.target.port,
      allowHalfOpen: true,
    });
    // An abort destroys the socket whenever it comes. The stack errors a
    // live session's streams as it aborts, but a session that has finished
    // can still be flushing to a peer that stopped reading, and only the
    // socket's destruction ends that write.
    const abort = () => socket.destroy();
    session.signal.addEventListener("abort", abort, { once: true });
    try {
      await once(socket, "connect", { signal: session.signal });
      await Promise.all([
        session.readable.pipeTo(Writable.toWeb(socket) as WritableStream<Uint8Array>),
        socket_readable(socket).pipeTo(session.writable),
      ]);
    } finally {
      session.signal.removeEventListener("abort", abort);
      // However the session ended. An abort can win the race with the
      // connection, which Node then still establishes.
      socket.destroy();
    }
  };
}

/** Datagrams from the host peer queued for the client before new ones drop. */
const UDP_QUEUE = 64;

/**
 * Proxies UDP sessions through the host's sockets. Each session gets its own
 * host socket connected to the session's original destination, so only that
 * peer's replies come back. Each datagram keeps its boundaries, including an
 * empty one.
 *
 * Datagrams from the client are sent one at a time, each after the last has
 * left the socket. Replies queue for the client up to 64 datagrams, and new
 * ones drop while the queue is full, as a congested network would. The
 * socket closes when the session's signal aborts, which is how an idle
 * session ends, or when the socket fails.
 *
 * @example
 * ```ts
 * import { nodeUdpProxy } from "lowland/node";
 *
 * host.forwardUdp(nodeUdpProxy({ loopback: "192.0.2.1" }));
 * ```
 */
export function nodeUdpProxy(options?: NodeProxyOptions): UdpHandler {
  return async (session) => {
    session.signal.throwIfAborted();
    const socket = createSocket("udp4");
    const failed = new AbortController();
    socket.on("error", (error) => failed.abort(error));
    const stop = AbortSignal.any([session.signal, failed.signal]);
    try {
      socket.connect(session.target.port, destination(session.target.hostname, options));
      await once(socket, "connect", { signal: stop });
      const replies = new ReadableStream<Uint8Array>(
        {
          start(controller) {
            socket.on("message", (message: Buffer) => {
              if ((controller.desiredSize ?? 0) <= 0) return;
              controller.enqueue(
                new Uint8Array(message.buffer, message.byteOffset, message.byteLength),
              );
            });
          },
        },
        new CountQueuingStrategy({ highWaterMark: UDP_QUEUE }),
      );
      const sent = new WritableStream<Uint8Array>({
        write: (datagram) =>
          new Promise<void>((resolve, reject) =>
            socket.send(datagram, (error) => (error ? reject(error) : resolve())),
          ),
      });
      await Promise.all([
        session.readable.pipeTo(sent, { signal: stop }),
        replies.pipeTo(session.writable, { signal: stop }),
      ]);
    } catch (error) {
      if (failed.signal.aborted) throw failed.signal.reason;
      // The session ending is how a UDP session finishes.
      if (session.signal.aborted) return;
      throw error;
    } finally {
      try {
        socket.close();
      } catch {
        // Already closed.
      }
    }
  };
}
