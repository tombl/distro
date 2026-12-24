# Lowland in Safari 26.4

A prebuilt page that checks Lowland, and the WebKit bugs that affect it, by itself. It needs Node to
serve it and nothing else: no install, no build. Not for merging.

## Run it

1. `node serve.mjs` in this directory. It serves `http://localhost:5180` and writes `results.txt`. If the
   port is taken it stops with an error: use `node serve.mjs 5181` and that port below.
2. Open `http://localhost:5180/?run=1` in the browser to test, and keep it in front. In an iOS simulator:

   ```sh
   xcodebuild -downloadPlatform iOS -buildVersion 26.4      # or 27.3, for the control
   xcrun simctl list runtimes                               # shows the version, the build and the identifier
   device=$(xcrun simctl create lowland-26 "iPhone 17" IDENTIFIER)
   xcrun simctl bootstatus "$device" -b && open -a Simulator
   xcrun simctl openurl "$device" 'http://localhost:5180/?run=1'
   ```

3. Wait about 10 minutes, until the first line of `results.txt` says `FINISHED`.

Checks 10 and 11 may crash the page. Safari then loads it again and the run goes on. If
`results.txt` has not changed for 5 minutes, open the same address again. Nothing is lost: the page
marks the check that it was in as crashed and goes on with the next. Note it if you had to do that: a page that
freezes is a different fault from one that crashes, and `results.txt` can't tell them apart.

`?run=2` starts all over. `?run=3&only=crash,growoff` runs only those checks (the names are in
`public/main.js`). Each run replaces `results.txt`, so copy it first.

Keep `results.txt`, the output of `simctl list runtimes`, and the version of WebKit itself, since the
browser's own version string is not proof of the engine:

```sh
xcrun simctl list runtimes -j | node -e '
  for (const r of JSON.parse(require("fs").readFileSync(0)).runtimes) console.log(r.version, r.buildversion, r.runtimeRoot)'
plutil -p "RUNTIME_ROOT/System/Library/Frameworks/WebKit.framework/Info.plist" | grep CFBundleVersion
```

## Real use first

Checks 1a to 1h are what people do: open a guest, run a few programs, load the page again, or close the guest
and open another. A guest that fails is tried again for 20 s, so the text tells "late" from "FAILED". For only
these, which takes about 5 minutes, open

    http://localhost:5180/?run=1&only=visit,visit495,reopen,reopen495,visitlocks,reopenlocks,visitboth,reopenboth

To compare #495 alone (1b) with the lock-wait change (1e), and with that and a lower limit for the kernel (1g), repeat each by itself, one after the other,
with the same number of runs. Either erase the simulator before every run or before none:

    http://localhost:5180/?run=11&only=visit495
    http://localhost:5180/?run=12&only=visitboth
    http://localhost:5180/?run=13&only=visitlocks

The others are limits and causes.

## What the checks say

A page on iOS has 16 GiB of address space. WebKit gives each of the first three memories 4 GiB, whatever
they ask for, so the kernel and two programs take 12 GiB. The other 4 GiB hold about 16 programs of 256 MiB.
The guest checks therefore run 4 programs at once, and check 5 shows how many more fit.

| Check | Good | Otherwise |
| --- | --- | --- |
| **1a, 1b, 1e, 1g. One guest per page load, 10 loads** | PASS | loading the page again breaks it: the guests of the pages before keep their memory |
| **1c, 1d, 1f, 1h. Reopening 5 guests in one page** | PASS | a closed guest keeps its memory. Fails from guest 1: Lowland does not work there |
| 2. Without `Symbol.asyncDispose` | PASS: neither symbol. Proves nothing where the browser has them | the library needs or defines them |
| 3. `memory.fill` after a grow | PASS | WebKit bug 303387 is there |
| 4. Grow while threads end, with the crash workaround | 10 of 10 | the workaround is not enough |
| 5. Short programs at once | shows how many a new machine starts, three times each | fewer than 4 fit |
| 6, 7. Memory recovery on a full page | most programs start again | ended programs keep their memory |
| 8. Opening and closing 20 guests, without #495 | PASS | a closed machine keeps its memory. The text says whether it came back within 60 s |
| 9. The same with #495 | PASS | #495 is not enough |
| 9a. The same with #495 and the lock-wait change | PASS | that is not enough either |
| 9b. The same without #495, but with sleeping workers ended after the close | PASS | that smaller fix is not enough |
| 10. WebKit's crash, without Lowland | a crash shows that WebKit bug 328088 is there | no crash: compare how long the memories grew with how long the workers took to stop |
| 11. Grow while threads end, without the workaround | a crash shows that the workaround is needed | no crash: it may not be |

A simulator uses the Mac's processor and memory, but has iOS's address space.

To imitate that address space in a Playwright build of WebKit, start it with `JSC_maxNumWasmFastMemories=3`
and open the page with `&hold=46`, which takes the first 46 GiB.

## What is in it

- `public/lib`: the library, kernel and agent at 9ae229f19ce5, with the crash workaround and the fallback for the disposal symbols.
- `public/lib-off`: the same library with the crash workaround switched off, using the kernel in `lib`.
- `public/lib-495`: the library, kernel and agent at 848023abc991, which has #495 too, and other changes.
- `public/lib-495-locks`: the same with the lock-wait change, at 824def3e76b7: a worker that waits for a lock in the kernel now lets WebKit end it.
- `public/lib-495-both`: the library in `lib-495-locks`, with one constant changed: the kernel's memory may grow to 1 GiB instead of 4. It uses the kernel and agent in `lib-495-locks`.
- `public/lib-wake`: the library in `lib`, which also overwrites a closed machine's memory and wakes everything that waits on it. An experiment.
- `public/*.erofs`, `public/boot.cpio`, `public/protocol.js`: the guest images and the test protocol of the same builds. The program in `grow-while-threads-end.erofs` is padded to about 230 functions, because the crash depends on their number.
