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

1. Make `code .` focus an open pane on the same folder (`packages/lowland/src/pkgs/code/open`). It extends the display protocol, so it waits for Tom.
2. Use less compiled code in Firefox, which allows 2044 MiB for each process (`MaxCodeBytesPerProcess` in its source). One pane with a TypeScript file takes about 1 GiB, and the page stopped responding after the fifth pane, at 2.0 GiB (`measure/panes.mjs`). Node processes share Node's own code. But the kernel's program cache lets go of a program 5 minutes after its last start, even while it runs, and the next Node then adds another 96 MiB. And each function that V8 optimises in the guest is a module of its own, which takes 192 KiB there, however small (`measure/share.mjs`). Lowland passed the first on to tombl/linux#144's owner, and the second to the Node thread.

Closed: VS Code runs one TypeScript server, not two (`image.sh` has the setting and the numbers). A bundle built before this has two.

Closed: its server doesn't start early (Lowland's decision). It would save 1.5 of the 5 s until the file tree, but workspaces that never open VS Code would pay for it. V8's code cache saves at most 0.1 s.

Closed: Markdown preview works in Chromium and stock Firefox 158, because `portal/build.sh` puts VS Code's three webview files in the pane's host. They belong to one VS Code version, so they have to change with it. The one-origin build (`serve.mjs`) lacks them.

Closed: the guest clock. It was 0.26-0.47 s behind the page here, and is 0-16 ms behind on main since #564.

Results so far are in `handover/results/lava-2026-12-26`.

## Build the bundle

Needs Nix, pnpm, Node 26.15.1, gh, zstd. `experiments/code/build.sh ARTIFACTS WORK OUT` does it all; its first lines say what goes in. ARTIFACTS holds `packages` and `bootstrap` of CI run 51764109680, which expire on 1 Jan 2027.

`handover/scripts/pack.sh` packs it, `final.mjs` tests it in both browsers. Measure with `experiments/code/measure`; each script's first lines give its command.

## Traps

- Programs in the old format don't run on this kernel, so CI's packages can't go into the image.
- Node needs ICU: without it, VS Code's server fails on `\p{L}`.
- Chrome on Linux limits a tab's private memory to 8 GB if the machine has 16 GB or less, 16 GB above that, and 32 GB above 32 GB. Playwright's Chromium runs without that limit. VS Code with a TypeScript file and a preview reaches about 7.7 GiB, of which 1.3 GiB is thread stacks that are reserved and hardly used.
- Playwright's Firefox 157 doesn't pass a frame's requests to its service worker, so a Markdown preview stays blank there. Stock Firefox 158 works.
- Firefox needs one localhost port per guest port (Mozilla bug 1613912), so the one-origin build (`serve.mjs`) fails there.
- Browsers cache files under `/_app/HASH/` for good. Test an update in a used profile (`tmp/up.sh`).
- The scripts in `handover/scripts` contain paths of the deleted VM.
