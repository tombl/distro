# Licences (from their own pages, 25 Dec 2026)
- VS Code, code-server: MIT. 94 of 94 bundled extensions: MIT in package.json (Copilot left out). Bundled TypeScript: Apache-2.0.
- Open VSX software: EPL-2.0. Registry terms (open-vsx.org/terms-of-use): each extension under its publisher's licence, may be proprietary; Eclipse grants none.
- Rate limit, free tier: < 3 requests/s, < 10,800/h, then HTTP 429 (EclipseFdn/open-vsx.org wiki, Rate-limiting). FAQ says a platform that integrates it is the one metered and billed.
# Doesn't work / choices
- Our ripgrep has no PCRE2: VS Code searches with lookaround or backreferences fail.
- Unknown folders open in Restricted Mode (no Git, no TypeScript, only a banner), so server runs with --disable-workspace-trust. Tom may want otherwise.
- Copilot runtime and extension left out; chat.disableAIFeatures in User settings.
- inotify: no events for host changes in shared folders.
- VS Code's terminal draws blank with WebGL in headless Chrome here; fine with gpuAcceleration off. Check in a real browser.
- Image 109 MB with VS Code and without Node.
# Native row, Chromium, three runs (native-measure.sh; project = packages/lowland at 22adab0d in /tmp/bench)
server answers 381/349/345 ms; page to file tree 3038/3095/2868; open file 206/321/193; TS error first 970/1001/643, again 124/631/552;
typing median 22/22/22, p95 25/31/29 ms; search 200/218/233 ms (1534 results, 260 files, same as rg); terminal 470/977/976; command 70/74/84; server+children PSS 1043/1027/1028 MB
# Next: guest row with experiments/code/measure.mjs once Node arrives; /tmp/bench must be put in the image; boot.js uses cpus: 1.
# FINAL (25 Dec, 14:30): report sent. Raw timings are native?, chromium?, firefox?, webkit? here; earlier native TypeScript numbers above are invalid (counted the file's own errors).
# Memory, 25 Dec 15:26 (paused for npm networking; then: memory report, `code .` time split, point 3)
- Tools: mem.mjs (steps + smaps), classify.py, maps.py. Runs /tmp/mem1 /tmp/mem2 /tmp/mem4 as is (8281/8236/8268 MiB after README), /tmp/mem3 with --js-flags=--liftoff-only (7605), /tmp/memw idle workers 0/50/100 (~11 MiB each: 8 stack, 1.5 malloc, .75 ?, .5 heap, .25 trusted).
- Run mem2 at README, MiB: guest process memories ~1820 in ~21 (nine 104-290 = Node); kernel memory 928; malloc (PartitionAlloc 2 MiB superpages) 990+932, only ~400 resident; large mallocs 153 (Node's wasm bytes 72.9 once); thread stacks 165 x 8 = 1320, 7 resident; JS heaps 586; V8 code range 512 fixed; trusted cage 240; wasm code 168; disk image 129; unknown 145 (.75 per worker). liftoff-only drops malloc by ~850: freed TurboFan memory. Kernel memory 928 lands in different places: classify by size.
- By step: shell 2024, code . 5318, main.ts 7480, README 8236.
