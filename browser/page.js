import { blockDevice, consoleDevice, entropyDevice, vsockDevice } from "lowland/devices";
import { bootMachine, MachinePanicError } from "lowland/machine";
import { decide, LineDecoder, readStatus, STATUS_PORT } from "/protocol.js";

// The disk, read from the server a MiB at a time and written in memory.
function lazyDisk(capacity) {
  const size = 1 << 20;
  const chunks = new Map();
  const load = (index) => {
    let chunk = chunks.get(index);
    if (!chunk) {
      chunk = fetch("/disk", { headers: { Range: `bytes=${index * size}-${(index + 1) * size - 1}` } })
        .then((response) => response.arrayBuffer())
        .then((buffer) => new Uint8Array(buffer));
      chunks.set(index, chunk);
    }
    return chunk;
  };
  const each = async (offset, data, visit) => {
    for (let done = 0; done < data.length; ) {
      const at = offset + done;
      const chunk = await load(Math.floor(at / size));
      const length = Math.min(data.length - done, size - (at % size));
      visit(chunk, at % size, data, done, length);
      done += length;
    }
    return data.length;
  };
  return {
    capacity,
    read: (offset, data) => each(offset, data, (chunk, at, target, done, length) => target.set(chunk.subarray(at, at + length), done)),
    write: (offset, data) => each(offset, data, (chunk, at, source, done, length) => chunk.set(source.subarray(done, done + length), at)),
    flush: async () => {},
  };
}

function output() {
  const decoder = new LineDecoder();
  return new WritableStream({
    write(chunk) { for (const line of decoder.write(chunk)) console.log(line); },
    close() { for (const line of decoder.close()) console.log(line); },
  });
}

window.run = async ({ cpus, seconds, capacity }) => {
  const { promise, resolve } = Promise.withResolvers();
  let status;
  const vsock = vsockDevice();
  vsock.listen(STATUS_PORT, async (connection) => {
    status = await readStatus((async function* () {
      for (let chunk; (chunk = await connection.read()).byteLength; ) yield chunk;
    })());
    connection.close();
  });
  const initramfs = new Uint8Array(await (await fetch("/initramfs")).arrayBuffer());
  const machine = await bootMachine({
    cpus,
    bootConsole: output(),
    initramfs: [initramfs],
    devices: [consoleDevice(new ReadableStream(), output()), entropyDevice(), vsock, blockDevice(lazyDisk(capacity))],
  });
  machine.exited.then((exit) => resolve(decide(status,
    exit.reason === "poweroff" ? "poweroff"
      : exit.reason === "crash" && exit.error instanceof MachinePanicError ? "panic"
      : { error: `machine ended (${exit.reason}): ${exit.error?.stack ?? ""}` })));
  setTimeout(() => resolve(decide(status, "timeout")), seconds * 1000);
  const result = await promise;
  await machine.close();
  return result;
};
