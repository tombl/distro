# Backup of the OpenGL work

This branch only keeps files that existed on one machine. It isn't meant to be
merged. The scripts contain that machine's paths under `/home/user`.

- `draft3.md`: the description for the OpenGL libraries' PR.
- `linux-164.md`: the description of tombl/linux#164.
- `rings.py`: changes `guest/drm.c` to use one virtio-gpu ring for commands and
  one for frames. `rings.sh` and `vsync.mjs` compare it with the unchanged
  library. It was measured only once.
- `today.mjs`, `fbshot.mjs`, `fb.mjs`: run the OpenGL and framebuffer tests in
  Chromium. `renderer-test.sh` serves them.
- `limit.*`, `mem.*`, `matrix.sh`, `leak3.sh`, `suite-draft3.sh`, `final.sh`:
  context limits, memory use and leaks. Results are in `final-measurements.txt`
  and `memory-matrix.txt`.
- `pw.mjs`, `pw.sh`, `browsers.nix`: Firefox and WebKit.
- `kernel-164.sh`, `pair-164.sh`, `run-164.sh`: build kernels with and without
  tombl/linux#164, and test them.
- `revert74.sh`, `linux-today.patch`: the test of Linux 7.4's import refusal.
- `env.sh`, `glprefix.sh`, `wlroots.nix`: the build environment, and wlroots with
  its GLES2 renderer.
