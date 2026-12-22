// SPDX-License-Identifier: MIT
import type { VsockConnection, VsockDevice } from "lowland/devices";
import type { DisplayHost, DisplayMessage } from "./display.ts";

interface Binding {
  origin: string;
  release?(): void;
}

interface Options {
  acquire(port: number, url: URL): Binding | Promise<Binding>;
  firstPort?: number;
  onError?(error: unknown): void;
}

// One guest-initiated vsock stream per view. HTTP follows its own path.
async function readURL(socket: VsockConnection) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let line = "";
  let remaining = 8192;
  while (remaining > 0) {
    const bytes = await socket.read();
    if (!bytes.length) return;
    remaining -= bytes.length;
    if (remaining < 0) break;
    line += decoder.decode(bytes, { stream: true });
    if (!line.includes("\n")) continue;
    if (line.indexOf("\n") !== line.length - 1) break;
    const url = new URL(line.slice(0, -1));
    if (
      url.protocol !== "http:" ||
      !["localhost", "127.0.0.1"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.port === "0"
    )
      throw new Error("Expected a guest localhost HTTP URL");
    return url;
  }
  throw new Error("Expected one URL line of at most 8192 bytes");
}

// acquire(port) supplies a browser origin, optionally leased until disconnect.
// Create one host per VM. A session can transfer a listener port to this host.
export function displayHost(
  vsock: Pick<VsockDevice, "listen">,
  { acquire, firstPort = 7000, onError = console.error }: Options,
): DisplayHost {
  let nextPort = firstPort;
  function listen(port: MessagePort) {
    let stopped = false;
    const listener = vsock.listen(nextPort++, async (socket) => {
      let binding: Binding | undefined;
      let channel: MessagePort | undefined;
      try {
        const url = await readURL(socket);
        if (!url || stopped) return;
        const eof = socket.read();
        let disconnected = false;
        eof.then(() => {
          disconnected = true;
        });
        binding = await acquire(Number(url.port || 80), url);
        if (stopped || disconnected) return;
        const src = new URL(binding.origin);
        src.pathname = url.pathname;
        src.search = url.search;
        src.hash = url.hash;
        const { port1, port2 } = new MessageChannel();
        channel = port1;
        channel.onmessage = () => socket.close();
        port.postMessage(
          { url: url.href, src: src.href, connection: port2 } satisfies DisplayMessage,
          [port2],
        );
        await eof;
      } catch (error) {
        onError(error);
      } finally {
        channel?.postMessage(null);
        channel?.close();
        binding?.release?.();
      }
    });
    port.onmessage = () => {
      stopped = true;
      listener.close();
      port.postMessage({ ended: true } satisfies DisplayMessage);
      port.close();
    };
    port.postMessage({ address: "vsock:2:" + listener.port } satisfies DisplayMessage);
  }
  return { listen };
}
