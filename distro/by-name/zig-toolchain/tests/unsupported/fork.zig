// error: fork() does not exist on this target
pub fn main() void {
    _ = @import("std").os.linux.fork();
}
