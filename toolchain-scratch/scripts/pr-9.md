**Based on `wasm-linux-23` (#6), since that's the next toolchain.**

Meson projects that link more than one library now link. Meson puts such links between `--start-group` and `--end-group`, and `wasm-ld` stopped with "unknown argument: --start-group".

GNU linkers need these options around archives that refer to each other. `wasm-ld` finds symbols in archives in any order, so it can accept them and do nothing. LLD already does the same for MinGW. The short forms `-(` and `-)` work too.

In a survey of Alpine packages, five stopped at exactly these two options, with no other linker option refused: iputils, libvdpau, opus, shared-mime-info and wayland-protocols. With the options dropped (and some others that only ELF linkers know), iputils builds. GLib needs this as well. distro's `apk-tools` recipe edits Meson's output to remove the options.

**Proof**
- All 238 of `wasm-ld`'s tests (`lld/test/wasm`) pass on x86-64 at 4853709d1bbf.
- The new test links two archives that need each other, with and without the options, and the output is the same byte for byte.
- No Meson project has been built with this linker yet. https://github.com/tombl/distro/pull/658 has a guest test that does.

**Open risk**: other options that only ELF linkers know, such as `--version-script`, are still refused. Ignoring those could hide a real difference once shared libraries work.

