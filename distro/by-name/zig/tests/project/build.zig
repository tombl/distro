const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});

    const sum = b.addModule("sum", .{
        .root_source_file = b.path("src/root.zig"),
        .target = target,
        .optimize = optimize,
    });
    const greeting = b.addTranslateC(.{
        .root_source_file = b.path("src/greeting.h"),
        .target = target,
        .optimize = optimize,
    });
    const checked = b.addLibrary(.{
        .name = "checked",
        .root_module = b.createModule(.{
            .target = target,
            .optimize = optimize,
            .link_libcpp = true,
        }),
    });
    checked.root_module.addCSourceFile(.{ .file = b.path("src/checked.cpp") });
    const exe = b.addExecutable(.{
        .name = "project",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .imports = &.{
                .{ .name = "greeting", .module = greeting.createModule() },
                .{ .name = "sum", .module = sum },
            },
        }),
    });
    exe.root_module.addCSourceFile(.{ .file = b.path("src/greeting.c"), .flags = &.{"-Wall"} });
    exe.root_module.linkLibrary(checked);
    b.installArtifact(exe);

    const tests = b.addTest(.{ .root_module = sum });
    b.step("test", "Run the tests").dependOn(&b.addRunArtifact(tests).step);
}
