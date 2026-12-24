// SPDX-License-Identifier: MIT
import type { TcpConnection } from "./types.ts";
import { WebSocketClient, type Message } from "./websocket.ts";

export type GuestWebSocketEvent =
  | { type: "message"; data: Message }
  | { type: "close"; code: number; reason: string }
  | {
      type: "open";
      readonly protocol: string;
      send(data: Message): Promise<void>;
      close(code?: number, reason?: string): Promise<void>;
    };

export interface GuestWebSocketOptions {
  origin: string;
  protocols?: string[];
  signal: AbortSignal;
}

// The public URL supplies Host and the request target. The same fixed guest
// listener as HTTP supplies the TCP connection, even for an HTTPS bridge.
export async function* guest_websocket(
  connect: (options: { signal: AbortSignal }) => Promise<TcpConnection>,
  url: URL,
  { origin, protocols, signal }: GuestWebSocketOptions,
): AsyncGenerator<GuestWebSocketEvent> {
  const client = await WebSocketClient.create(url, origin, protocols);
  const connection = await connect({ signal });
  const writer = connection.writable.getWriter();
  const reader = connection.readable.getReader();
  let finished = false;
  try {
    await writer.write(client.request);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("WebSocket ended without a close frame");
      // Pause parsing this TCP chunk until each required write clears backpressure.
      for (const effect of client.receive(value)) {
        switch (effect.type) {
          case "write":
            await writer.write(effect.bytes).catch((error) => {
              // A server may close its socket right after its close frame,
              // which resets the flow when the reply arrives.
              if (client.state !== "closed") throw error;
            });
            break;
          case "open":
            yield {
              type: "open",
              protocol: effect.protocol,
              async send(data) {
                await writer.write(client.send(data));
              },
              async close(code, reason) {
                await writer.write(client.close(code, reason));
              },
            };
            break;
          case "message":
            yield effect;
            break;
          case "close":
            // Drain the close reply before sending FIN. Resetting the flow
            // here can discard the last frame on its way to the guest.
            await writer.close().catch(() => {});
            if (effect.failed) throw new Error("WebSocket protocol error");
            finished = true;
            yield { type: "close", code: effect.code, reason: effect.reason };
            return;
        }
      }
    }
  } finally {
    if (!finished) connection.close();
    reader.releaseLock();
    writer.releaseLock();
  }
}
