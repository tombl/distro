# Native addons for npm packages

No package on npm ships a build for `linux/wasm32`. This experiment lets an unchanged project, with an unchanged lockfile, use builds that Lowland ships.

- `ports.cjs`: the hook. Load it with `NODE_OPTIONS=--require=/path/ports.cjs`. It uses Node's public `module.registerHooks()`. Builds are packages under `/usr/lib/node/NAME/VERSION/`, and each names the one package version that it was built for in `peerDependencies`.
- `plain/`: the same for Lightning CSS alone, without a hook. Node's `require()` already looks in `/usr/lib/node`. `index.js` picks the version.
- `rust/`: the target and scripts that built Lightning CSS 1.33.0 and Rolldown 1.6.0. `port-rd.py` applies the rule "wasm32, unless it is Linux" to the crates.
- `tests/`: the scripts behind the results. They expect a tree at `/work`, which isn't here, so read them as a record.
- `logs/`: their output.

## Results

- The Vite 8 `react-ts` template: `npm ci` and `vite build` work in Node and in Firefox, with the same output names as on x86-64 Linux. `tsc` and `oxlint` have no build here.
- A version without a build stops with a message that names the versions there are.
- `vite dev` works in Firefox 159: 10 of 10 runs, each with four hot updates (`tests/dev-ff.mjs`). It is ready in 1.3 s. Firefox holds 0.54 GiB of compiled code at most with Rolldown, and 1.0 GiB with Lightning CSS too, which the template only loads with `css.transformer`. The guest's kernel has no inotify, so Vite looked for changes by polling.
- For Rolldown 1.5.0, which has no build here, the hook says so on stderr. Rolldown then uses the WASI build that npm installed, if Node has `WebAssembly`. Otherwise it stops.
- `rolldown.watch()` fails on the kernel that was used, which has no inotify.
- Bundled code that asks for a native package is refused, as its version can't be known.

## Traps

- Build Rolldown with `cargo rustc --crate-type cdylib` and full LTO. With plain `cargo build` it links and `vite build` passes, but `parseSync`, `Watcher` and more are missing. Compare the exports with an official binding (`tests/keys.cjs`). Only the raw transfer functions may differ: they are for 64-bit targets.
- `node_api.h` takes every `__wasm__` target for WASI, so Node looks for `napi_register_wasm_v1` and an ordinary Linux addon doesn't register. The crates here export both names.
- `limit-rdylib-exports` has to be true in the target, or `#[no_mangle]` functions of dependencies aren't exported.
