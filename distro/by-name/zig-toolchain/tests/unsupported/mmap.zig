// error: mmap() does not exist on this target
const std = @import("std");

pub fn main() !void {
    _ = try std.posix.mmap(null, 65536, .{ .READ = true }, .{ .TYPE = .PRIVATE, .ANONYMOUS = true }, -1, 0);
}
