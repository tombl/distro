**Based on `wasm-linux-23` (#6), so that distro can take both in one rebuild.**

Clang in a guest can now rebuild a program while it is running. `wasm-ld` used to stop with "Text file busy". A link that runs out of disk space now also leaves the old program as it was.

LLVM writes its output to a mapped temporary file and renames that over the old one. A file can't be mapped in a guest, and then LLVM opened the old output and overwrote it. It now keeps the temporary file, writes the data to it and renames it. Output to stdout and to devices such as `/dev/null` doesn't change.

**Proof**

| Check | Before | After |
|---|---|---|
| Relink a running program, in a guest, with Clang 22 from distro's main | "Text file busy" | replaced, and the old one keeps running |
| The same on x86-64 with this branch, with file mapping refused | "Text file busy" | replaced, same bytes as a normal link |
| Disk full, on x86-64 | the old file is overwritten with part of the new one | an error, and the old file is unchanged |
| Temporary files left behind | none | none |

`lld/test/wasm` passes, 237 of 237, and so does LLVM's own `FileOutputBuffer` test, also with mapping refused.

**Open risks**
- **This exact branch has not run in a guest.** The guest run used the same patch on LLVM 22.
- A link now needs room for the old and the new file at the same time, as it does on other systems.
- LLVM's main branch has the same problem. This has not been reported there.

The guest test is a few lines for distro's `clang-test.sh`. It goes in with the change that pins this.
