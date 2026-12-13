const std = @import("std");

const linux = std.os.linux;
const c = @cImport({
    @cDefine("_GNU_SOURCE", "1");
    @cInclude("pthread.h");
    @cInclude("signal.h");
    @cInclude("sys/resource.h");
    @cInclude("sys/stat.h");
    @cInclude("sys/time.h");
    @cInclude("time.h");
});
const greeter = @import("greeter");

extern fn zig_c_smoke(size: usize, mode: usize, offset: usize, ns: usize, timeval_size: usize) c_int;
extern fn zig_cpp_smoke() c_int;

fn matchLayout(comptime T: type, comptime C: type) void {
    if (@sizeOf(T) != @sizeOf(C) or @alignOf(T) != @alignOf(C))
        @compileError(@typeName(T) ++ " layout differs from " ++ @typeName(C));
}

comptime {
    matchLayout(std.c.timespec, c.struct_timespec);
    matchLayout(std.c.timeval, c.struct_timeval);
    matchLayout(std.c.itimerspec, c.struct_itimerspec);
    matchLayout(std.c.rusage, c.struct_rusage);
    matchLayout(std.c.Sigaction, c.struct_sigaction);
    matchLayout(std.c.sigset_t, c.sigset_t);
    matchLayout(std.c.pthread_attr_t, c.pthread_attr_t);
    matchLayout(std.c.pthread_mutex_t, c.pthread_mutex_t);
    matchLayout(std.c.pthread_cond_t, c.pthread_cond_t);
    if (@offsetOf(std.c.rusage, "maxrss") != @offsetOf(c.struct_rusage, "ru_maxrss") or
        @offsetOf(std.c.rusage, "nivcsw") != @offsetOf(c.struct_rusage, "ru_nivcsw") or
        @offsetOf(std.c.Sigaction, "mask") != @offsetOf(c.struct_sigaction, "sa_mask") or
        @offsetOf(std.c.Sigaction, "flags") != @offsetOf(c.struct_sigaction, "sa_flags"))
        @compileError("libc field offset mismatch");
}

fn checkLinux() !void {
    if (@sizeOf(linux.timespec) != 16 or @intFromEnum(linux.SYS.clock_gettime64) != 403 or
        @intFromEnum(linux.SYS.futex_time64) != 422 or @intFromEnum(linux.SYS.llseek) != 62)
        return error.WrongABI;

    var now: linux.timespec = undefined;
    if (linux.clock_gettime(.MONOTONIC, &now) != 0 or now.nsec < 0 or now.nsec >= std.time.ns_per_s)
        return error.ClockFailed;
    if (linux.nanosleep(&.{ .sec = 0, .nsec = std.time.ns_per_ms }, null) != 0)
        return error.SleepFailed;

    var word: u32 = 0;
    const result = linux.futex_4arg(&word, .{ .cmd = .WAIT, .private = true }, 1, &.{ .sec = 0, .nsec = 1 });
    if (linux.errno(result) != .AGAIN) return error.FutexFailed;
    var usage: std.c.rusage = undefined;
    if (std.c.getrusage(std.c.rusage.SELF, &usage) != 0 or
        usage.utime.usec < 0 or usage.utime.usec >= std.time.us_per_s)
        return error.GetrusageFailed;

    const file = linux.openat(linux.AT.FDCWD, "/tmp/zig-offset", .{ .ACCMODE = .RDWR, .CREAT = true }, 0o600);
    if (linux.errno(file) != .SUCCESS) return error.OpenFailed;
    const fd: i32 = @intCast(file);
    defer _ = linux.close(fd);
    var offset: u64 = 0;
    const pos = (1 << 32) + 7;
    if (linux.llseek(fd, pos, &offset, linux.SEEK.SET) != 0 or offset != pos) return error.SeekFailed;
}

fn checkBufferedMap(io: std.Io) !void {
    const file = try std.Io.Dir.cwd().createFile(io, "/tmp/zig-map", .{ .read = true });
    defer file.close(io);
    try file.writeStreamingAll(io, "zig");
    var map = try std.Io.File.MemoryMap.create(io, file, .{ .len = 3 });
    defer map.destroy(io);
    if (!std.mem.eql(u8, map.memory, "zig")) return error.MapReadFailed;
    try map.setLength(io, 65537);
    if (!std.mem.eql(u8, map.memory[0..3], "zig")) return error.MapResizeFailed;
    try map.setLength(io, 3);
    map.memory[0] = 'Z';
    try map.write(io);
    map.memory[0] = 0;
    try map.read(io);
    if (!std.mem.eql(u8, map.memory, "Zig")) return error.MapWriteFailed;
}

fn waitForCancel(io: std.Io, started: *std.Io.Event, gate: *std.Io.Event) !void {
    started.set(io);
    try gate.wait(io);
}

fn checkCancellation(io: std.Io) !void {
    var started: std.Io.Event = .unset;
    var gate: std.Io.Event = .unset;
    var waiter = try io.concurrent(waitForCancel, .{ io, &started, &gate });
    started.waitUncancelable(io);
    try io.sleep(.fromMilliseconds(10), .awake);
    if (waiter.cancel(io)) |_| {
        return error.UnexpectedWake;
    } else |err| {
        if (err != error.Canceled) return err;
    }
}

pub fn main(init: std.process.Init) !void {
    const jump_result = zig_c_smoke(
        @sizeOf(c.struct_stat),
        @offsetOf(c.struct_stat, "st_mode"),
        @offsetOf(c.struct_stat, "st_size"),
        @offsetOf(std.c.timespec, "nsec"),
        @sizeOf(std.c.timeval),
    );
    const generated = try std.fmt.parseInt(i32, @embedFile("generated"), 10);
    if (greeter.add(generated, jump_result) != 42) return error.CInteropFailed;
    if (zig_cpp_smoke() != 42) return error.CppExceptionsFailed;
    try checkLinux();
    try checkBufferedMap(init.io);

    const args = try init.minimal.args.toSlice(init.arena.allocator());
    if (args.len != 3 or
        !std.mem.eql(u8, args[1], "alpha") or
        !std.mem.eql(u8, args[2], "beta"))
    {
        return error.InvalidArguments;
    }
    const environment_value = init.environ_map.get("ZIG_SMOKE") orelse
        return error.MissingEnvironment;
    if (!std.mem.eql(u8, environment_value, "works")) {
        return error.InvalidEnvironment;
    }

    var thread_value: usize = 0;
    const thread = try std.Thread.spawn(.{}, struct {
        fn run(value: *usize) void {
            value.* = 42;
        }
    }.run, .{&thread_value});
    thread.join();
    if (thread_value != 42) return error.ThreadFailed;

    const child = try std.process.run(init.gpa, init.io, .{
        .argv = &.{ "/bin/busybox", "echo", "hello from zig clone child" },
    });
    defer init.gpa.free(child.stdout);
    defer init.gpa.free(child.stderr);
    if (!std.mem.eql(u8, child.stdout, "hello from zig clone child\n") or
        child.stderr.len != 0)
    {
        return error.ChildOutputMismatch;
    }
    switch (child.term) {
        .exited => |status| if (status != 0) return error.ChildFailed,
        else => return error.ChildFailed,
    }
    try checkCancellation(init.io);
}
