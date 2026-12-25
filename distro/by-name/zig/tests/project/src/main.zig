const std = @import("std");
const c = @import("greeting");
const sum = @import("sum");

extern fn checked_sum(a: c_int, b: c_int) c_int;

pub fn main(init: std.process.Init) !void {
    const args = try init.minimal.args.toSlice(init.arena.allocator());
    const a = try std.fmt.parseInt(i32, args[1], 10);
    const b = try std.fmt.parseInt(i32, args[2], 10);
    const checked = checked_sum(a, b);
    if (checked >= 0 and checked != sum.add(a, b)) return error.WrongSum;
    if (c.greet(c.stdout, &.{ .name = c.GREETING, .value = checked }) < 0) return error.WriteFailed;
}
