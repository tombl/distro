const std = @import("std");
const Io = std.Io;

fn serve(io: Io, server: *Io.net.Server, clients: usize) !void {
    for (0..clients) |_| {
        const stream = try server.accept(io);
        defer stream.close(io);
        var in: [128]u8 = undefined;
        var out: [128]u8 = undefined;
        var reader = stream.reader(io, &in);
        var writer = stream.writer(io, &out);
        const line = try reader.interface.takeDelimiterInclusive('\n');
        try writer.interface.print("echo {s}", .{line});
        try writer.interface.flush();
    }
}

fn request(io: Io, port: u16, n: usize) !void {
    const address: Io.net.IpAddress = try .parse("127.0.0.1", port);
    const stream = try address.connect(io, .{ .mode = .stream });
    defer stream.close(io);
    var in: [128]u8 = undefined;
    var out: [128]u8 = undefined;
    var reader = stream.reader(io, &in);
    var writer = stream.writer(io, &out);
    try writer.interface.print("client {d}\n", .{n});
    try writer.interface.flush();
    var expected: [32]u8 = undefined;
    const reply = try reader.interface.takeDelimiterInclusive('\n');
    if (!std.mem.eql(u8, reply, try std.fmt.bufPrint(&expected, "echo client {d}\n", .{n}))) return error.BadReply;
}

const Shared = struct {
    mutex: Io.Mutex = .init,
    total: u64 = 0,
    threadlocal var mine: u64 = 0;
    fn add(shared: *Shared, io: Io) void {
        for (0..1000) |_| {
            mine += 1;
            shared.mutex.lockUncancelable(io);
            defer shared.mutex.unlock(io);
            shared.total += 1;
        }
        if (mine != 1000) @panic("thread-local storage is shared");
    }
};

pub fn main(init: std.process.Init) !void {
    const io = init.io;
    const gpa = init.gpa;
    var buffer: [256]u8 = undefined;
    var stdout: Io.File.Writer = .init(.stdout(), io, &buffer);
    const out = &stdout.interface;

    var shared: Shared = .{};
    var threads: [4]std.Thread = undefined;
    for (&threads) |*thread| thread.* = try .spawn(.{}, Shared.add, .{ &shared, io });
    for (threads) |thread| thread.join();
    try out.print("threads {d}\n", .{shared.total});

    const cwd: Io.Dir = .cwd();
    try cwd.createDirPath(io, "zig-test/a/b");
    try cwd.writeFile(io, .{ .sub_path = "zig-test/a/b/file", .data = "contents\n" });
    const data = try cwd.readFileAlloc(io, "zig-test/a/b/file", gpa, .limited(100));
    defer gpa.free(data);
    try out.print("file {s}", .{data});
    try cwd.deleteTree(io, "zig-test");

    const child = try std.process.run(gpa, io, .{ .argv = &.{ "sh", "-c", "echo child $0; exit 7", "argument" } });
    defer gpa.free(child.stdout);
    defer gpa.free(child.stderr);
    try out.print("{s}exit {d}\n", .{ child.stdout, child.term.exited });

    const missing = std.process.run(gpa, io, .{ .argv = &.{"no-such-program"} });
    if (missing != error.FileNotFound) return error.WrongSpawnError;

    const address: Io.net.IpAddress = try .parse("127.0.0.1", 0);
    var server = try address.listen(io, .{});
    defer server.deinit(io);
    var serving = try io.concurrent(serve, .{ io, &server, 8 });
    var clients: Io.Group = .init;
    for (0..8) |n| try clients.concurrent(io, struct {
        fn run(i: Io, port: u16, number: usize) void {
            request(i, port, number) catch |err| std.debug.panic("client {d}: {t}", .{ number, err });
        }
    }.run, .{ io, server.socket.address.getPort(), n });
    try clients.await(io);
    try serving.await(io);
    try out.writeAll("tcp 8 clients\n");
    try out.flush();
}
