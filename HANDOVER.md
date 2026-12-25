# Handover: display and input, up to a Wayland compositor (25 Dec 2026)

**Goal:** framebuffer, DRM/KMS, input and a Wayland compositor on Lowland. The prototype works; landing it in pieces is left.

**Open decision (Tom): is a display worth 143 KB more kernel?** Brotli -11 on `wasm` 1924d3a0aac8: 1,523,246 → 1,666,548 bytes (+9.4%; gzip +184,779, raw +521,828). Every machine of such a build pays it. Until he answers, linux#162 stays a draft and no shipped kernel grows.

## Run the demo
Prebuilt, 24 MB, needs only Node (the Nix build uses 26). **Not tried in this form:**

    git clone --depth 1 --single-branch -b backup/gui-demo-page https://github.com/tombl/distro gui-demo-page
    cd gui-demo-page && PORT=8080 node server.js gui.cpio lowland

From source with Nix, run on x86_64 Linux only (never on a Mac; `nix run` instead of `nix build` not tried):

    nix build "github:tombl/distro?ref=gui/wayland#gui-demo" && PORT=8080 ./result/bin/gui-demo

Trust the linuxwasm Cachix cache first, or Nix compiles LLVM. The demo itself is not in the cache.

- Open `http://localhost:8080`, not an IP. The server listens on 127.0.0.1 and sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which the page needs. On another host, add HTTPS.
- Click the picture and type. Alt+F1 switches windows. `/?run=cage%20--%20havoc` starts cage instead.
- Sources, all pushed: distro `gui/wayland` 3bf694168d7a (`apps/gui-demo`), linux `gui/virtio-gpu` b0da937fb45f, musl `master` at faecef080b0f. This is the morning prototype, older than the PRs.

| Playwright's | tinywl + terminal | cage | Key to canvas, median / p95 (test client) |
|---|---|---|---|
| Chromium 156 | 60 fps | works (earlier build) | 10.9 / 15.5 ms |
| Firefox 157 | 59 fps | not tried | 13.0 / 16.9 ms |
| WebKit 27.2 | 60 fps | not tried | 10.6 / 14.0 ms |

Firefox ran with `javascript.options.wasm_js_promise_integration` = true (`about:config`). Released Chrome, Firefox and Safari were not tried. Chromium hung once with a client that destroys its buffers, not in 31 more runs; cause unknown.

## PRs and branches
| What | Head | State |
|---|---|---|
| linux#159 memfd | 51a21c5e0109 | merged, pinned by distro main |
| linux#162 `gui/drm-nommu` | 6ff0347e53a6 | draft, mergeable; this version tested in Node only |
| linux#165 `gui/virtio-config-write` | 3b9b843cc710 | draft, **conflicts with `wasm`** |
| musl#32 `gui/memfd-create` | c83af4f82966 | draft, **conflicts with `master`**; ships with distro#581 |
| linux `gui/udmabuf` | 76b108ada8ed | no PR; includes #159 and #162 |
| distro `gui/device-gpu` | 5976b7db28a8 | no PR; green in 3 engines; pins old linux f79254008f6e |
| distro `gui/device-input` | 3dfc2db3ac0b | no PR; green in 3 engines; pins linux#165 |

Ports (wayland, wlroots, cage, havoc, ...) are only on `gui/wayland`. linux `backup/udmabuf-test-merge` 594f9788785c is a throwaway.

## Decisions
- Tom: kernel options go in `distro/by-name/linux/package.nix`, not defconfig. A host import lands with the pin that needs it. PRs start from trunk; avoid drafts. No new Nix packages, Nix checks or shell tests.
- Lowland: nothing shipped grows yet; never push to a ready PR without asking; ports wait for distro#691.
- This work: `wl_shm` is `pread`/`pwrite` on a memfd, no mmap emulation; one virtio-gpu device, shared with OpenGL.

## Left, in order
1. Tom's answer. If no, stop and keep the branches.
2. linux#162: rerun the distro suites. linux#165: merge `wasm`, drop its defconfig commit.
3. `gui/device-gpu`: options on only in the display's own build, final pin (with linux#164 if merged), CHANGELOG conflict, suites, PR.
4. `gui/device-input` together with linux#165: its import `virtio.config_written` is needed even with input off. The device branches conflict in two export lists.
5. `gui/udmabuf`, then ports and a page-flip test on distro#691.

## Traps
- `/dev/fb0` stays blank until a mode is set or `echo 0 > /sys/class/graphics/fb0/blank`.
- `FRAMEBUFFER_CONSOLE` must be off. libinput needs `library(`, not `shared_library(`.
- Green CI on linux#162 doesn't compile the driver: the option is off.
- linux#154 must return EPERM for hole punching on write-sealed memfds.

Kernel build and test commands, scripts, logs and rules: `README.md` on this branch.
