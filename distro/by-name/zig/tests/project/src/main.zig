const std = @import("std");
const sum = @import("sum");

pub fn main(init: std.process.Init) !void {
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    var buffer: [64]u8 = undefined;
    var out = std.Io.File.stdout().writer(init.io, &buffer);
    try out.interface.print("{d}\n", .{sum.add(
        try std.fmt.parseInt(i32, args[1], 10),
        try std.fmt.parseInt(i32, args[2], 10),
    )});
    try out.interface.flush();
}
