import assert from "node:assert/strict";
import test from "node:test";
import { assert_bytes } from "../../test/helpers.ts";
import { bootMachine } from "../machine/index.ts";
import { O } from "./abi.ts";
import { connect_session } from "./agent.ts";
import { create_guest_client } from "./client.ts";
import { guestAgent, SeekMode } from "./index.ts";
import { openat, syscall } from "./syscalls.ts";

test("reading a sparse file on tmpfs uses no memory for its holes", async (t) => {
  const agent = guestAgent();
  const machine = await bootMachine({ cpus: 1, plugins: [agent] });
  try {
    const session = await connect_session(agent.vsock, t.signal);
    const { fs, mount } = create_guest_client(session);
    await fs.mkdir("/sparse");
    await mount("tmpfs", "/sparse", { type: "tmpfs" });

    // Data in the middle of one page, and an end that is not on a page boundary.
    const contents = new Uint8Array(1024 * 1024 + 5);
    const data = new TextEncoder().encode("data");
    contents.set(data, 300_000);

    /** Makes the file, and checks that `use` leaves its holes unallocated. */
    async function keeps_holes(path: string, use: () => Promise<void>) {
      const file = await fs.open(path, { createNew: true, write: true });
      await file.truncate(contents.byteLength);
      await file.seek(300_000, SeekMode.Start);
      assert.equal(await file.write(data), data.byteLength);
      await file.close();
      const { blocks } = await fs.stat(path);
      assert.ok(blocks > 0 && blocks * 512 < contents.byteLength / 2, `it has ${blocks} blocks`);
      await use();
      assert.equal((await fs.stat(path)).blocks, blocks);
    }

    await t.test("with read()", () =>
      keeps_holes("/sparse/read", async () => {
        assert_bytes(await fs.readFile("/sparse/read"), contents);
      }),
    );

    // No program in the test system is sure to use sendfile(), so the agent does.
    await t.test("with sendfile()", () =>
      keeps_holes("/sparse/sent", async () => {
        const from = await openat(session, "/sparse/sent", O.RDONLY, 0);
        const to = await openat(session, "/sparse/received", O.WRONLY | O.CREAT, 0o666);
        const sendfile64 = 71; // include/uapi/asm-generic/unistd.h
        while ((await syscall(session, sendfile64, to, from, 0, contents.byteLength)).ret > 0n);
        await from.close();
        await to.close();
        assert_bytes(await fs.readFile("/sparse/received"), contents);
      }),
    );
  } finally {
    machine.close();
    await machine.closed;
  }
});
