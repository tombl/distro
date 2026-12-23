# Display in the Lowland site

A Linux process can offer a local HTTP document to a browser. One vsock
connection owns one presentation. A display accepts any number of them.
The HTTP server has an independent lifetime.

## Embed directly

[display.ts](display.ts) and [host.ts](host.ts) are private site modules.
[build.nix](build.nix) emits ES modules for the browser and guest.
The site starts one display and runs [the guest session](../../session).
The library itself starts no display. The same workspace executable runs
with or without the welcome document.

```text
Browser page                 Linux guest
  boot machine  ───────────► /init → httpd :8080
  displayHost   ◄── vsock ── /etc/session → workspace
    guest session iframe
      workspace ◄── vsock ── terminal       preview README.md
        ├─ Terminal iframe ◄──── HTTP + WebSocket ──► PTY
        └─ Preview iframe  ◄──── HTTP ──────────────► Markdown files
```

Each arrow marked vsock carries a URL and a lifetime. The browser maps the
guest port to an origin, and a service worker relays HTTP to the guest. The
workspace owns the split. The page knows only the session and the relay.


Include the [view package](../../../../distro/by-name/view/package.nix) alongside
BusyBox in `mkImage` (`packages = [ busybox view ];`), or install it with
`apk add view` from a repository built with this change. The example assumes
a running Lowland VM with an HTTP server listening on the guest network
interface on port 3000 and a browser bridge for that port. The URL uses
`localhost` to name the guest. A server bound only to guest loopback is
unreachable through the current network adapter.

```js
import { displayHost } from "./host.js"
import { serve } from "./display.js"

const host = displayHost(agent.vsock, {
  acquire(port) {
    // This site already routes https://PORT.localhost.low.land to this VM.
    return { origin: `https://${port}.localhost.low.land` }
  }
})

const display = await serve(host, view => {
  document.body.append(view)
})

const child = await guest.spawn(["/usr/bin/view", "http://localhost:3000/"], {
  env: { LOWLAND_DISPLAY: display.address }
})
```

Create one host per VM. Give each destination its own `serve` call.
Pass the address to any process that should inherit that destination. In
the guest, `view URL` in the foreground waits for closure, `view URL &` runs
in the background, and `exec view URL` replaces the calling process.

The host calls `acquire(port, url)` with the numeric guest port and a URL
object. It may return a promise. Supply an already routed browser origin,
plus an optional `release()` called once after the connection ends. No
server is started by the display. For an example using a finite pool of
service workers see [the site HTTP adapter](origins.ts).

## Guest clients

Use the shell command for an existing URL. A server that also needs to
handle requests can watch the view alongside its listening socket. Both
clients default to `LOWLAND_DISPLAY` and accept an explicit destination.

The `view` APK also installs [a C header](../../../../distro/by-name/view/view.h).
The returned descriptor is close-on-exec. Check for errors before adding
it to a poll loop.

```c
#include <err.h>
#include <lowland/view.h>

int fd = view_open("http://localhost:3000/", NULL);
if (fd < 0)
    err(1, "open view");
```

The [Python client](../../../../distro/by-name/python-view/lowland_view.py) is in
`python-view`. This example serves the current directory and lets Linux
choose a guest TCP port. The server stops when the display closes the view.

```python
from http.server import SimpleHTTPRequestHandler
from select import select
from socketserver import TCPServer
from lowland_view import view_open

with TCPServer(("", 0), SimpleHTTPRequestHandler) as server:
    port = server.server_address[1]
    with view_open(f"http://localhost:{port}/") as view:
        while view not in select([server, view], [], [])[0]:
            server.handle_request()
```

Neither client reads a response. The socket has no application data after
the URL. Readability signals closure, and closing the descriptor yourself
dismisses the view. Use normal HTTP or WebSockets for application traffic.

## Ownership

- The callback receives a `<lowland-view>` with a guest URL string in
  `view.url` and a browser iframe in `view.frame`. Style them with CSS.
  The callback can run concurrently for multiple views. Returning keeps
  the connection alive. Throwing closes that view and logs the error.
- Use `view.close()` to end the connection and remove the element.
  `view.closed` resolves whichever peer closes first. Removing the node
  alone does not close the guest connection. Use `moveBefore` within a
  document to preserve a loaded iframe.
- `display.close()` stops accepting new views. Existing ones stay alive.
  Leaving the embedding page closes its displays and views.
- A nested embedder can pass a MessagePort to the VM owner's
  `host.listen(port)`. The [window client](../windows/window.ts)
  forwards these requests across frame boundaries. Titles, tabs and
  placement belong to the embedding application.

## Wire format and limits

`LOWLAND_DISPLAY=vsock:2:7000` names the host CID and port. A program on
the same kernel as its display uses `unix:/DIRECTORY/display-N` instead. The
path is absolute, at most 107 bytes of letters, digits, `.`, `_`, `-` and
`/`, with no component that is empty or starts with a dot. Clients reject
anything else, because a page can choose the address a program uses.
`displayHost` takes an `address` option to name such a transport, as
[the native helper](../../scripts/native.ts) does. The first vsock listener defaults to 7000, configurable with `firstPort`. Each new listener
uses the next port. Reserve a non-overlapping range for the VM.

A client writes one UTF-8 HTTP URL followed by LF, up to 8192 bytes including
LF. The authority must be localhost or 127.0.0.1 with no credentials.
The client keeps both directions open. There are no more messages.
Disconnect ends the view. There is no acknowledgement of page load, so
a successful client exit does not establish that the document loaded.

Run `nix build --impure --no-link -f apps/site/src/display/check.nix`
from the repo root for the host tests and guest checks for the C command
and a Python HTTP server. The bare test image still contains just BusyBox
and the view APK. This check needs neither a browser nor a bridge.
For the host tests alone run `node --test apps/site/src/display/host.test.mjs`.

The [browser suite](../../../../experiments/windows/tests/display.spec.mjs) also boots a VM
from a bare page and exercises the guest binary, HTTP server and DOM.
