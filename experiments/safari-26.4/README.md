# Lowland in Safari 26.4

A prebuilt page that checks Lowland, and the WebKit bugs that affect it, by itself. It needs Node to
serve it and nothing else: no install, no build. Not for merging.

## Run it

1. `node serve.mjs` in this directory. It serves `http://localhost:5180` and writes `results.txt`. If the
   port is taken it stops with an error: use `node serve.mjs 5181` and that port below.
2. Open `http://localhost:5180/?run=1` in the browser to test, and keep it in front. In an iOS simulator
   (these commands have not been tried yet):

   ```sh
   xcodebuild -downloadPlatform iOS -buildVersion 26.4      # if that is refused, 26.5
   xcrun simctl list runtimes                               # shows the version, the build and the identifier
   device=$(xcrun simctl create lowland-26 "iPhone 17" IDENTIFIER)
   xcrun simctl bootstatus "$device" -b && open -a Simulator
   xcrun simctl openurl "$device" 'http://localhost:5180/?run=1'
   ```

3. Wait about 10 to 15 minutes, until the first line of `results.txt` says `FINISHED`.

Checks 8 and 9 are expected to crash the page. Safari then loads it again and the run goes on. If
`results.txt` has not changed for 4 minutes, open the same address again. Nothing is lost: the page
marks the check that it was in as crashed and goes on with the next.

`?run=2` starts all over. `?run=3&only=crash,growoff` runs only those checks (the names are in
`public/main.js`). Each run replaces `results.txt`, so copy it first.

Keep `results.txt`, the output of `simctl list runtimes`, and the version of WebKit itself, since the
browser's own version string is not proof of the engine:

```sh
xcrun simctl list runtimes -j | node -e '
  for (const r of JSON.parse(require("fs").readFileSync(0)).runtimes) console.log(r.version, r.buildversion, r.runtimeRoot)'
plutil -p "RUNTIME_ROOT/System/Library/Frameworks/WebKit.framework/Info.plist" | grep CFBundleVersion
```

## What the checks say

| Check | Good | Otherwise |
| --- | --- | --- |
| 1. Linux guest | PASS | Lowland does not work there |
| 2. Without `Symbol.asyncDispose` | PASS: neither symbol | the library needs or defines them |
| 3. `memory.fill` after a grow | PASS | WebKit bug 303387 is there |
| 4. Grow while threads end, with the crash workaround | 10 of 10 | the workaround is not enough |
| 5. Memory recovery on a full page (5b with #495) | most programs start again | the page stays full |
| 6. Opening and closing 20 guests, without #495 | PASS | the page does not get the memory of closed guests back |
| 7. The same with #495 | PASS | #495 is not enough |
| 8. WebKit's crash, without Lowland | a crash shows that WebKit bug 328088 is there | no crash: compare how long the memories grew with how long the workers took to stop |
| 9. Grow while threads end, without the workaround | a crash shows that the workaround is needed | no crash: it may not be |

A simulator uses the Mac's processor and memory. It shows the behaviour of that WebKit version, not the
memory limits of an iPhone or iPad.

## What is in it

- `public/lib`: the library, kernel and agent at 9ae229f19ce5, with the crash workaround and the fallback for the disposal symbols.
- `public/lib-off`: the same library with the crash workaround switched off, using the kernel in `lib`.
- `public/lib-495`: the library, kernel and agent at 848023abc991, which has #495 too, and other changes.
- `public/*.erofs`, `public/boot.cpio`, `public/protocol.js`: the guest images and the test protocol of the same builds.
