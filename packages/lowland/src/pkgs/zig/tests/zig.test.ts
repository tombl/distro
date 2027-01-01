// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { zig } from "../../index.ts";

// An explicit musl target and -static used to pull in Zig's own malloc,
// which cannot use the page allocator that calls musl's malloc.
const program = `const std = @import("std");
threadlocal var count: u32 = 0;

fn work(total: *std.atomic.Value(u32)) void {
    count += 1;
    _ = total.fetchAdd(count, .seq_cst);
}

pub fn main(init: std.process.Init) !void {
    var total: std.atomic.Value(u32) = .init(0);
    var threads: [3]std.Thread = undefined;
    for (&threads) |*t| t.* = try .spawn(.{}, work, .{&total});
    for (threads) |t| t.join();
    if (total.load(.seq_cst) != 3) return error.SharedThreadLocal;

    const bytes = try std.heap.page_allocator.alloc(u8, 100000);
    defer std.heap.page_allocator.free(bytes);
    @memset(bytes, 'x');
    try std.Io.File.stdout().writeStreamingAll(init.io, bytes[99997..]);
}
`;

test("zig builds and runs programs with musl", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, zig(), options, { cpus: 2 });
  assert.equal(await guest.text(["zig", "version"]), `${zig().version}\n`);
  await guest.fs.writeTextFile("/tmp/x.zig", program);
  const target = ["-target", "wasm32-linux-musl"];
  for (const flags of [["-lc"], ["-lc", ...target], target, ["-lc", "-static"]]) {
    const argv = ["zig", "build-exe", "x.zig", ...flags];
    await t.test(argv.join(" "), async () => {
      await guest.text(argv);
      assert.equal(await guest.text(["./x"]), "xxx");
      await guest.fs.remove("/tmp/x");
    });
  }

  await t.test("undefined functions fail at link time", async () => {
    await guest.fs.writeTextFile(
      "/tmp/missing.zig",
      'extern "c" fn missing() void; pub fn main() void { missing(); }\n',
    );
    const { status, stderr } = await guest.run(["zig", "build-exe", "missing.zig"], {
      cwd: "/tmp",
    });
    assert.equal(status.success, false);
    assert.match(new TextDecoder().decode(stderr), /undefined symbol: missing/);
  });

  await t.test("zig cc", async () => {
    await guest.fs.writeTextFile(
      "/tmp/hello.c",
      '#include <stdio.h>\nint main(void) { puts("hello"); }\n',
    );
    await guest.text(["zig", "cc", "hello.c", "-o", "hello"]);
    assert.equal(await guest.text(["./hello"]), "hello\n");
  });
});
