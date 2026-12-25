const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const sum = b.addModule("sum", .{
        .root_source_file = b.path("src/root.zig"),
        .target = target,
        .optimize = optimize,
    });
    const exe = b.addExecutable(.{
        .name = "project",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{.{ .name = "sum", .module = sum }},
        }),
    });
    b.installArtifact(exe);

    const tests = b.addTest(.{ .root_module = sum });
    b.step("test", "Run the tests").dependOn(&b.addRunArtifact(tests).step);
}
