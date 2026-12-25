# Handover: OpenGL in a guest, drawn by the browser's WebGL2

**Goal.** Ordinary Linux OpenGL ES programs draw through WebGL2, over the display thread's virtio-gpu device. The prototype works; what remains is turning it into PRs. Everything below was tested with software WebGL only, never on a real GPU.

## Run the demo

Prebuilt, Node only. The files are what the live demo served, but these commands are untried:

    git clone --depth 1 -b backup/opengl-demo-page https://github.com/tombl/distro opengl-demo && cd opengl-demo
    PORT=8080 node webgl/demo/serve.mjs lowland rootfs.erofs    # open http://localhost:8080/

From source, untried on this branch. An almost identical tree of `gui/gl` built and ran on x86_64 Linux; the kernel took about 5 minutes. macOS is untried:

    git clone -b backup/opengl https://github.com/tombl/distro && cd distro
    PORT=8080 nix run --accept-flake-config .#gl-demo

- Built from: distro `backup/opengl` (code from `gui/gles-backup` 8b26b4c2), linux `gui/gl` ddd0f29afd80, musl faecef080b0f (on `master`), and the compositor from distro 7035ad4f (on `gui/wayland`). The Nix files pin all of them.
- One port, 8080 unless `PORT` is set. `serve.mjs` sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`. Use `localhost` or HTTPS.
- Pages: `/` is a Wayland desktop, drag the gears. `/?run=kmscube&arg=-D&arg=/dev/dri/card0&arg=-A`, `/?run=eglgears&env=WIDTH=600,HEIGHT=600` (desktop GL), `/?run=bench&vsync=0`. `/?run=leak` exists only in the prebuilt page.
- Chromium 159: everything above. Firefox 157 (with a window) and Playwright's WebKit 27.2: the desktop, `bench`, `share` and `isolation`, last run before the 64 MB heap change. Headless Firefox had no WebGL2. Safari is untested.

## PRs and branches

| What | Head | State |
|---|---|---|
| linux#164 `gui/attach-imports` | 69373a6c2898 | Draft. Waits for linux#162 (6ff0347e53a6, draft) |
| distro `gui/gpu-renderer` | 7fb28a1a | No PR. Stacked on `gui/device-gpu` 5976b7db; 141 integration and 17 Chromium tests passed |
| distro `gui/gles-vendor` | c1ba6e23 | No PR. Newest libraries: 50 MB heaps, no Emscripten in the build |
| distro `gui/gl` | 40ad1e96 | Prototype. **Has the data leak; don't build on it** |
| linux `backup/opengl-proof`, `backup/opengl-74-test`; distro `backup/opengl-test-merge` | a906886c, eb35dc59, f5660602 | Throwaway merges used for tests |

## Decisions

- Tom: only he merges. No new drafts: push a branch, and open the PR when it should merge or needs CI. PRs start from trunk, stacked 2 or 3 deep at most. No new tests in Nix. Kernel options are chosen in distro. A host half ships with the kernel pin that needs it.
- Lowland: the split into four PRs, one heap per GL context, vendoring Emscripten's GL file, and basing the libraries on distro#691. Only Lowland marks PRs ready.
- This thread: a generated GL stream rather than Mesa's virgl; keep linux#164 rather than take upstream's 1e3b08de6327; the device signals fences in order.

## What's left, in order

1. When linux#162 merges, check linux#164 against current `wasm` and tell Lowland.
2. When `gui/device-gpu` lands, update `gui/gpu-renderer` from `main` and open its PR. Read distro#700 first. The distro's kernel build must enable the display options in linux#164's description, plus `UDMABUF` for OpenGL.
3. When recipes may go on distro#691: cut `gui/gles-vendor` down to libEGL, libGLESv2, libgbm and the host renderer, with a recipe and Node tests (leak, isolation, share, contexts). The description is in `packages/webgl/backup/draft3.md`.
4. Then libwayland-egl, wlroots' GLES2 renderer and their recipes.
5. When linux#111 (7.4) lands, allow dma-buf imports with 3D again. It contains the upstream refusal, which stops all our OpenGL.

## Traps

- The guest needs `/dev/udmabuf` and linux#164, or `eglCreateContext()` fails.
- `/dev/fb0` stays black until `echo 0 >/sys/class/graphics/fb0/blank`.
- Synchronous GL calls get slow (p90 15 to 20 ms) beside a program drawing to vsync. `backup/rings.py` may help; it was measured once. Two frames can fit in one vsync.
- Page WebGL has one error flag, so a GL error can reach the wrong program. One upload over about 16 MB aborts.
- Scripts in `packages/webgl/backup` contain the old machine's paths. Its README lists them; `more/` has one-off scripts, `results/` raw output.

Checks that passed: `nix build .#checks.x86_64-linux.lowland-check-tests-integration -L`, then `browser-tests-check-chromium`, on `gui/gpu-renderer`.
