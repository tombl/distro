const std = @import("std");

pub fn main(init: std.process.Init) !void {
    const c = @cImport(@cInclude("stdlib.h"));
    if (c.atoi("19") != 19) return error.HostLibcFailed;
    try std.Io.File.stdout().writeStreamingAll(init.io, "19");
}
