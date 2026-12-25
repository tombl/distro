# LLVM runs destructors when longjmp() returns to the same function

When a C++ function calls `setjmp()`, and something it calls uses `longjmp()` to
return there, LLVM's WebAssembly code first destroys the function's local
objects. The function then goes on using them, and destroys them again when it
returns.

C++ forbids a `longjmp()` that skips a destructor which a `throw` caught at the
`setjmp()` would run. `setjmp.cc` doesn't do that: its object is made before
`setjmp()` and is still in scope at the jump, so its destructor should run once,
when `run()` returns.

## Build and run

From the root of this repository:

```sh
mkdir -p build
nix develop .#sdk -c sh -c 'for o in 0 1 2; do
  clang++ -std=c++23 -O$o -o build/setjmp-O$o bugs/llvm-setjmp-destructors/setjmp.cc
done'
nix run . -- --share-ro "$PWD/build:/tmp/build"
```

Then in the guest, for each of `0`, `1` and `2`:

```sh
/tmp/build/setjmp-O0; echo "exit status $?"
```

To compare with a native build, use the same version of clang:

```sh
nix shell --inputs-from . nixpkgs#llvmPackages_22.clang -c \
  clang++ -std=c++23 -O2 -o build/setjmp-native bugs/llvm-setjmp-destructors/setjmp.cc
build/setjmp-native
```

## What it prints

Every build starts with the same lines, which are right. Addresses differ.

```
without longjmp:
  made 0x861080
  worked, value 42
  destroyed 0x861080
with longjmp:
  made 0x861080
```

After them, a native x86-64 build prints this at `-O0`, `-O1` and `-O2`, with
clang 22.1.8 and with GCC 14.2.0, and exits with 0. GCC's address sanitizer
reports nothing at any of the three.

```
  jumped, holding 0x55555556b020
  destroyed 0x55555556b020
done
```

In a guest, with this repository's clang 22.1.8, `-O0` and `-O1` destroy the
object before the jump arrives. The pointer is then empty, and the program exits
with 0:

```
  destroyed 0x861080
  jumped, holding 0
done
```

At `-O2` the compiler keeps the old pointer, so the object is freed twice and
musl's `free()` stops the program, with exit status 139:

```
  destroyed 0x861080
  jumped, holding 0x861080
  destroyed 0x861080
error running user module: RuntimeError: unreachable
    at setjmp-O2.get_meta
    at setjmp-O2.__libc_free
    at setjmp-O2.free
    at setjmp-O2.operator delete(void*)
    at setjmp-O2.operator delete(void*, unsigned long)
    at setjmp-O2.run(bool)
Segmentation fault
```

## Cause

`longjmp()` is a WebAssembly exception with a tag of its own. In the code for
`run()`, the call to `work()` is inside a `try_table` with `catch_all_ref`, for
the C++ cleanup. That catches the `longjmp()` too, runs the destructor and throws
again. Only then does the outer `catch __c_longjmp` see it and go back to
`setjmp()`.

`WebAssemblyLowerEmscriptenEHSjLj.cpp` arranges it so: it makes existing cleanups
unwind to its `longjmp()` handler. Our LLVM fork, at `6b041328fe84`, doesn't
change that file, so the bug is upstream's. I didn't test an unpatched LLVM build
or a newer release.

## Where it showed up

Poppler 26.12.0 crashes on a broken PNG in `PngEmbedder::create()`
(`poppler/ImageEmbeddingUtils.cc`), where libpng reports errors with `longjmp()`.
