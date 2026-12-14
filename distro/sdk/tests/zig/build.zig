const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const dep = b.dependency("greeter", .{ .target = target, .optimize = optimize });

    const generator = b.addExecutable(.{
        .name = "generate",
        .root_module = b.createModule(.{
            .root_source_file = b.path("generate.zig"),
            .target = b.graph.host,
            .link_libc = true,
        }),
    });
    const generated = b.addRunArtifact(generator).captureStdOut(.{});

    const exe = b.addExecutable(.{
        .name = "zig-smoke",
        .root_module = b.createModule(.{
            .root_source_file = b.path("main.zig"),
            .target = target,
            .optimize = optimize,
            .link_libcpp = true,
            // The full C++ diagnostics embed absolute host paths in the APK.
            .sanitize_c = if (optimize == .Debug) .trap else null,
        }),
    });
    exe.root_module.addAnonymousImport("generated", .{ .root_source_file = generated });
    exe.root_module.addImport("greeter", dep.module("greeter"));
    exe.root_module.addCSourceFile(.{ .file = b.path("c-smoke.c"), .flags = &.{"-Werror"} });
    exe.root_module.addCSourceFile(.{ .file = b.path("cpp-smoke.cc"), .flags = &.{"-Werror"} });
    b.installArtifact(exe);
}
