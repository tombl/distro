# WebKit loses a stored file that a service worker sends as a page

A service worker answers a page load with a stored file. If its garbage collector runs while WebKit
moves the page to a new process, the load fails with `WebKitBlobResource error 1`. Sending the
file's bytes instead avoids it. This is why `apps/site/service-worker.js` sends a page's contents.

## Try it

    node server.mjs

Open `http://localhost:8080/?gc=1` in Safari. The tab reloads itself until a load is lost.
`?gc=1&body=buffer` is the control. Use a new port (`node server.mjs 8081`) for each set of options,
because an installed worker keeps its old ones. The options are listed in `index.html`.

## Measure it

Each script prints one line of JSON per set of options.

- Playwright, from the root of this repository, for 40 seconds with 2 browsers and no extra load:

      nix develop .#checks.x86_64-linux.browser-tests-check-webkit -c \
        node webkit-lost-file/run.mjs 40 2 0 'body=file&gc=1'

- Safari 26 or later, after `sudo safaridriver --enable`:

      node safari.mjs 240 'body=file&gc=1' 'body=buffer&gc=1'

- Safari without remote control. It quits Safari between runs:

      node tab.mjs 200 'body=file&gc=1' 'body=buffer&gc=1'

- A build of WebKit's main, unpacked from https://webkit.org/build-archives/:

      RELEASE=/path/to/Release node tab.mjs 150 'body=file&gc=1' 'body=buffer&gc=1'

## Results, 25 December 2026

`results.jsonl` has the result of each run. `error` counts failed loads and `hung` counts loads that took over
20 seconds, which is https://bugs.webkit.org/show_bug.cgi?id=325840. In runs of `tab.mjs`, `runs` is
the number of loads each tab made. `stopped` and `neverStarted` count tabs that made no progress for
10 seconds, after some loads or on the first. A last tab that ran out of time is in neither.
Error texts are kept for the first Playwright runs only. Every failure in `safari.mjs` runs was
Safari's error page for a `blob:` address.

Runs without `"note": "with write.js"` used an earlier `index.html`, which wrote the file with
`createWritable()` instead of a worker. Safari 18 doesn't have that. The service worker was the same.

`safari-18.6-error.jpg` shows a lost load. `main-331572.log` is WebKit's log of one, in a build of
its main (331572@main, d8e21fca1191590f19ad135448892b63e175a221).
