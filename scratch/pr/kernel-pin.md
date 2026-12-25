Guests get the six kernel changes that were merged after https://github.com/tombl/distro/pull/613. This only moves the pin, from `be70ec941bbf` to `6ef2b9e4596d`. None of them needs a host change.

| What changes in a guest | Kernel PR |
|---|---|
| Programs can create in-memory files with `memfd_create()` and seal them | https://github.com/tombl/linux/pull/159 |
| `ps` and `top` no longer wait for a program that computes | https://github.com/tombl/linux/pull/116 |
| A program that computes no longer holds up new programs or devices while another CPU is idle | https://github.com/tombl/linux/pull/91 |
| Reading `/proc/cpuinfo` no longer waits for a busy CPU | https://github.com/tombl/linux/pull/146 |
| When memory runs out, a program fails instead of possibly waiting for ever | https://github.com/tombl/linux/pull/112 |
| A program that calls `clone3()` gets `ENOSYS` instead of stopping the machine | https://github.com/tombl/linux/pull/158 |

https://github.com/tombl/musl/pull/32, which declares `memfd_create()`, must not reach users before this lands.

## Proof

In an orb, on this pin: the 137 guest integration tests, the 9 runner tests, the 16 Chromium tests, the LTP filesystem test, the kcmp kselftest, and the kernel headers check pass.

A new test for `memfd_create()` and its seals fails on main's kernel with "Function not implemented" and passes on this one. **It isn't in this PR**, because new tests now go to https://github.com/tombl/distro/pull/691. I didn't test the other five changes again; their PRs have the evidence.

## Risk

I haven't run Firefox, WebKit or the other VM tests with this kernel. CI does.
