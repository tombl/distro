# OpenGL demo page, already built

A throwaway branch, not for merging. It needs only Node and a browser:

    PORT=8080 node webgl/demo/serve.mjs lowland rootfs.erofs

Then open <http://localhost:8080/>. Use `localhost` or HTTPS: other plain HTTP
addresses can't use shared memory, and the page needs it. A server of your own
must send these headers with every file, and `application/wasm` for `.wasm`:

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: require-corp

These files are copies of what the live demo served. Sources and build commands
are in `HANDOVER.md` on tombl/distro's `backup/opengl` branch. The kernel is
tombl/linux ddd0f29afd80 (GPL-2.0), glmark2 is GPL-3.0 and BusyBox is GPL-2.0.
