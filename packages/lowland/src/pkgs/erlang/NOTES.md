# Erlang/OTP: stopped early, nothing has run

Stopped on 2026-12-25, a few minutes in, because the port was deprioritised.
There is no recipe and no test. No emulator was compiled, for the guest or
natively, so there are no measurements. Elixir (1.20.5) was only downloaded.

Source: OTP 29.2.1, `otp_src_29.2.1.tar.gz`, sha256
`f0e009b4279f0ec8c1071b470e83203ffe510ba48ac978f1f5ab394552b72491`.

## From reading the source

- No hard blocker found, but the emulator's threads, atomics and signals were
  not looked at, and neither was how it behaves in a guest.
- `mmap()`: the uses are behind `HAVE_MMAP`, and there is code for systems
  without it. Whether configure answers "no" here was not checked.
- `dlopen()`: the uses in the driver loader and socket NIF that were read are
  behind `HAVE_DLOPEN`, which `config.site` already answers "no".
- `fork()` is the work. Each needs `posix_spawn()`, or leaving out:

| File | For | State |
|---|---|---|
| `sys_drivers.c` | starting erl_child_setup | drafted |
| `erl_child_setup.c` | every port program and `os:cmd` | drafted: it starts itself again as the child, so `start_new_child()` is unchanged |
| `epmd.c` | `epmd -daemon`, for distribution | drafted, and wrong: `g->argv` is NULL in a normal build |
| `erlexec.c` (2) | not read; probably `-detached` | to do |
| `erlc.c` | `erlc`, which the OTP build uses | to do |
| `inet_gethost.c` | the native name resolver | to do |
| `erl_call.c` | the erl_call tool | to do |
| `run_erl.c` (3) | embedded start-up | to do, or don't build it |

`patches/spawn.patch` is the draft of the first three. It has never been
compiled.

## Building

`./configure --build=x86_64-linux-gnu --host=wasm32-unknown-linux-musl
--disable-jit --enable-static-nifs --without-termcap --without-ssl` with the
SDK's compiler configured `erts` without an error. `--enable-bootstrap-only` is
refused when cross-compiling. A second run, without it, was stopped part-way.
