# Handover: VS Code in the Lowland workspace

**Goal (Tom):** type `code .` in the workspace's Terminal and get VS Code in a pane. This is an experiment. It delivers a demo and numbers, no PR, and nothing lands from it. The demo works in Chromium and Firefox.

## Branches in tombl/distro (I have no PRs)

| Branch | Head | State |
| --- | --- | --- |
| `experiment/vscode-megamerge` | `ebd73c60` | All source, in `experiments/code` and `packages/lowland/src/pkgs/code` |
| `demo/vscode-bundle` | `77f33e4f` | The bundle Tom uses, built from `50ac03b5`. Leave it as it is |
| `backup/vscode-workspace` | this one | The source, plus `handover/`: scripts, raw results, notes, screenshots, Node |
| `backup/vscode-dlopen-base` | on `4eea5717` | Keeps the commit that `experiments/code/default.nix` pins; #702 was rebased to `ae113a41` |

Others' work it uses: Node with JIT `8875cfea` (`packages/node-regexp`), Node with dlopen `c47816a9` (`experiment/node-dynamic`), distro#549 `4d7c601b`, distro#702, linux#147 `42914218`, musl#28 `303e85ac`, llvm-project#8 `d9d9337e`. All these PRs are open drafts.

## Decisions

- **Tom:** the server and extensions never run on the browser's JS engine. No polling with sleep; measurements run on his machines.
- **Lowland:** the base is `packages/node-regexp` plus the dlopen commits. Workspace trust stays off in the demo. A second `code .` on the same folder focuses the open pane, and a different folder opens a new one; do this with the next real change. Dropping npm's headers is for the demo only. Test the clock lag on main at `9cfe8f278cd4` first.
- **Mine:** code-server 4.151.0's unmodified `lib/vscode`, without Copilot. Guest programs come from the pinned dlopen toolchain.

## Left, in order

1. Read the measurements, which run on Tom's lava (run 9). They ask what a server started in advance or a V8 code cache saves, why TypeScript is about 10 times slower, and where Firefox's memory goes. First single runs: `handover/results/first-runs.md`.
2. Test the guest clock on main at `9cfe8f278cd4`. Here it was 0.4 s behind the page.
3. Make `code .` focus an open pane on the same folder (`packages/lowland/src/pkgs/code/open`).
4. Fix Markdown preview. Its `service-worker.js` gets a 404, because browsers fetch that script past the pane's bridge worker. Serving the file is probably not enough (from the source, untested): VS Code's worker would then send the preview's other requests to the static host.
5. Find why a second VS Code window ran out of memory in Firefox. It was not retested on the current bundle.

## Build the bundle

Needs Nix, pnpm, Node 26.15.1, gh, zstd. I ran these steps one by one, not as one script; the `build.sh … ports` line is rebuilt from its usage text.

```sh
git clone -b backup/vscode-workspace https://github.com/tombl/distro vsc && cd vsc && pnpm install
V=~/vsc; H=$PWD/handover/files; mkdir -p $V/{ci/finished,code-server,node-root,npm-root/usr} $V/bundle/lowland-vscode/public
for a in packages bootstrap; do gh run download 51764109680 -R tombl/distro -n $a -D $V/ci/$a; done   # packages expires 1 Jan 2027
tar -xf $V/ci/packages/packages.tar.zst -C $V/ci/finished
curl -sSfL https://github.com/coder/code-server/releases/download/v4.151.0/code-server-4.151.0-linux-amd64.tar.gz | tar -xz -C $V/code-server --strip-components=1
curl -sSfL https://nodejs.org/dist/v26.15.1/node-v26.15.1-linux-x64.tar.xz | tar -xJ -C $V/npm-root/usr --strip-components=1 --wildcards '*/bin/np[mx]' '*/lib/node_modules/npm'
tar -xJf $H/node-26.15.1-wasm32-dynamic-small-icu.tar.xz -C $V/node-root; zstd -dc $H/hello.tar.zst | tar -x -C $V
export LOWLAND_FINISHED=$V/ci/finished LOWLAND_FETCHED=~/.cache/lowland/build LOWLAND_BUILT=$V/ci/built
install -Dm644 -t packages/lowland/assets $V/ci/bootstrap/{vmlinux.wasm,agent.cpio}
node packages/lowland/ci/packages.ts seed $V/ci/bootstrap/seed.erofs
pnpm --filter=lowland build; pnpm --filter=@lowland/windows-tests build   # ends with ENOEXEC for apk: expected, the pages are done
experiments/code/vscode.sh $V/code-server/lib/vscode $V/guest-tree
NPM=$V/npm-root experiments/code/portal/build.sh $V/guest-tree $V/node-root $V/hello $V/bundle/lowland-vscode/public ports
cp experiments/code/portal/local.mjs $V/bundle/lowland-vscode/serve.mjs && node $V/bundle/lowland-vscode/serve.mjs 5900
```

`handover/scripts/pack.sh` packs it, `final.mjs` tests it in both browsers. Measure with `experiments/code/measure`; each script's first lines give its command.

## Traps

- The image scripts hide Nix's errors (`2>/dev/null`). If one stops silently, run `nix build -L -f experiments/code linux agent root addons ripgrep`.
- Programs in the old format don't run on this kernel, so CI's packages can't go into the image.
- Node needs ICU: without it, VS Code's server fails on `\p{L}`.
- Chrome kills a tab at 8 GiB of private memory; VS Code with a TypeScript file and a preview reaches 8.2 GiB.
- Firefox needs one localhost port per guest port (Mozilla bug 1613912), so the one-origin build (`serve.mjs`) fails there.
- Browsers cache files under `/_app/HASH/` for good. Test an update in a used profile (`tmp/up.sh`).
- The scripts in `handover/scripts` contain paths of the deleted VM.
