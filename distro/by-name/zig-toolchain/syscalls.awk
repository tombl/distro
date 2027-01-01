# Generate Zig's Linux syscall enum from the target sysroot. Feed the
# result through the C preprocessor so the header owns all the numbers.
/^#define SYS_/ {
    name = substr($2, 5)
    names[++count] = name
    calls[name] = $2
}

END {
    print "#include <sys/syscall.h>"
    print "pub const SYS = enum(usize) {"
    for (i = 1; i <= count; i++) {
        name = names[i]
        if (name == "syscalls" || name == "arch_specific_syscall") continue

        # std.os.linux picks time32 when both variants exist. Expose only
        # the variant that accepts a kernel_timespec on this target.
        if ((name "_time64") in calls || (name "64") in calls) continue
        field = name == "_llseek" ? "llseek" : name
        print "    " field " = " calls[name] ","
    }
    print "};"
}
