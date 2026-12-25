Any program could stop the whole machine by calling `clone3()`. It now fails with `ENOSYS`, so libraries fall back to `clone()`.

A child here starts at the function its parent gives `clone()`, and `clone3()` has no place for one. The kernel started a task with nothing to run and hit `BUG_ON(!fn)`. This uses upstream's own switch for such architectures, as hexagon and sh do. The build prints upstream's `#warning` for it.

**Proof**, on `wasm` at be70ec941bbf: a program that calls `clone3()` ends the machine before the change. With it, the program sees `ENOSYS` and the machine runs on.

Replaces https://github.com/tombl/linux/pull/141, the same commit on the Linux 7.4 branch, so that this need not wait for the upgrade. It needs no host change. The guest test follows in tombl/distro once its kernel pin can move here.

**Lands after:** nothing.
