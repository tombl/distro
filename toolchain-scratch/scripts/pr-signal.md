A C program that installs `void handler()` with `signal()` no longer dies with SIGSEGV when the signal arrives. The host insisted on a function with exactly one parameter. Older C programs and 93 of the Open POSIX tests leave the parameter out.

The host now calls whatever function the program installed. The same goes for a function started with `clone()`.

**Proof.** The new test installs a handler without parameters and one that returns a value. On main it is killed by signal 11, with `Invalid function signature`. With this change it passes, and so do the checks `signal-correctness`, `signal-exec`, `signal-handler-escape` and `threads`. The count of Open POSIX tests is from https://github.com/tombl/distro/pull/566, and I have not run them again.

**Open risks**
- A handler that takes a 64-bit integer still fails, because JavaScript can't pass it a number.
- A thread's start function without parameters, given to `pthread_create()`, still fails. That call is inside musl, and https://github.com/tombl/musl/pull/23 fixes it.
- https://github.com/tombl/distro/pull/581 changes the line above the one changed here, so whichever lands second has a small conflict.

It needs nothing else to land first, and rebuilds no package. It replaces https://github.com/tombl/distro/pull/566, which made the same change on top of https://github.com/tombl/distro/pull/549.
