# Bridge site

Serves an HTTP site running inside a Linux-in-wasm guest (a page on the
cross-origin-isolated main site) at a separate bridge origin, so a browser can
navigate to it as an ordinary URL.

The main page calls `serveGuest({ hub, fetch })` (`./client`) once. `hub` is a
fixed origin (`https://hub.localhost.low.land` in production); the guest family is the
hub origin with the `hub` label swapped for a canonical decimal port, so
`https://8080.localhost.low.land` is guest port 8080. Nothing is pre-declared:
origins bind lazily, on demand.

A cold navigation to a guest origin lands on the static `index.html`, which
registers `/_bridge_sw.js` at scope `/` (the script sits at the root because a
worker cannot claim above its own directory; everything else is namespaced so
hosted sites keep every path outside `/_bridge`) and shows the connecting page.
That page embeds a short-lived requester iframe of `hub/_bridge/requester.html`,
which broadcasts an idempotent "this origin is wanted" demand on a same-site
`BroadcastChannel`. The VM page holds an exclusive Web Lock (one provider tab)
and embeds `hub/_bridge/provider.html`, which relays each demand up. `serveGuest`
validates the demanded origin against the family, derives its port, and — the
existing mechanism — embeds a hidden `/_bridge/bridge.html` iframe of that
origin. The iframe relays a fresh `MessagePort` to the origin's service worker
on each `bridge:ready`. The worker then
intercepts navigations to that origin, forwards each over the port to the bound
`fetch(port)` handler, and answers with the guest's response; the connecting
page polls `/_bridge/status` and reloads once the relay is live. Each bind
persists for the VM tab's lifetime, so its iframe also repairs the origin's
worker if it restarts. Port-number parsing lives in exactly two places: the
fallback page validating its own hostname, and `serveGuest` validating a
demanded origin.

`index.html` is also the unavailable page. It installs the worker, demands a VM,
and reloads when `/_bridge/status` reports a live relay. A guest handler failure
is returned as a plain-text 502. This deliberately keeps the bridge focused on
transport instead of maintaining a second error-page application.

The VM page transfers each response body to the worker as a stream. Where the
browser can't transfer one, as in Safari before 27, the worker asks for the
body one chunk at a time over the reply port.

## Guest WebSockets

A page served by `fetchToHttp` can use `new WebSocket("/echo")` against the
same guest listener as HTTP. The browser skips service workers for native
WebSocket handshakes, so the bridge worker inserts a classic script from
`/_bridge/websocket.js` before the first guest script in ordinary HTML.
The shim delegates destinations outside the page's own origin to the native
constructor. Applications and frames need no Lowland windowing API.

The service worker transfers a MessagePort to the VM page once per socket.
The VM page uses the handler's `webSocket` method to perform an HTTP/1.1
upgrade over guest TCP. The public URL supplies the Host header, and the
document origin supplies Origin. Like HTTP on an HTTPS bridge, a public
`wss:` URL still reaches the guest over plain TCP. The bridge does not forward
browser cookies or negotiate compression. Each open socket uses its own port
until close, independent of service worker restarts.

Injection is best effort. Encoded and partial responses are skipped, a
restrictive script policy can block the shim, and worker globals keep their
native WebSocket constructor. Code that needs the shim explicitly can load
`<script src="/_bridge/websocket.js"></script>` on a controlled guest page.
An HTTP-only custom handler receives no injection.

## Local testing

No deploy needed: `*.bridge.localhost` resolves to 127.0.0.1 natively in
Chrome and Firefox (not Safari).

```
pnpm artifacts && pnpm -r build   # once, from the repository root
node server.ts
```

The server prints its dynamically allocated main and bridge ports. Open the
printed `main.bridge.localhost` URL with `/vm.html` appended and, in another
tab, replace `hub` in the printed bridge URL with a guest port. The VM page
boots a real guest serving busybox httpd on 8080, so replacing `hub` with
`8080` reaches it (boot log on the VM page). Port 8081 runs a small WebSocket test peer.
Other ports bind too, even without a guest listener. The main URL without `/vm.html` is the same
wiring with a stub echo handler, keyed on the demanded port. `pnpm test` runs
the whole flow headlessly. The guest root image comes from
`$LOWLAND_TEST_ASSETS`, or from building `.#test-assets` when it is unset.

The VM page, the hub, and the guest origins must all be **same-site** — that is
why the recipe uses `main.bridge.localhost`, not `127.0.0.1`: browsers partition
a cross-site iframe's service-worker registration *and* its `BroadcastChannel`,
so a partitioned worker never intercepts top-level navigations and a partitioned
rendezvous never reaches the VM page. The same constraint holds in production:
the VM at `low.land` and `*.localhost.low.land` share the `low.land` site. A
separate registrable domain would not work. `GET /_bridge/status` on a guest
origin reports whether a VM page is currently relaying it.

## Building and hosting

`nix build .#bridge-site` produces a provider-neutral static site. CI publishes
each `main` build with `publish.sh` to the `localhost.low.land` bucket on
tombl.net's Garage, which serves `*.localhost.low.land`. The objects carry
their own `Content-Type` and `Cache-Control: no-cache`; the host adds the rest.
Serve the result at both `hub.localhost.low.land` and `*.localhost.low.land`.
The host must:

- terminate TLS for the wildcard family;
- serve files from the derivation at every hostname in that family;
- fall back to `index.html` for paths which are not real files; and
- add these headers to `/_bridge/bridge.html`, `/_bridge/bridge.js`,
  `/_bridge/provider.html`, `/_bridge/provider.js`,
  `/_bridge/requester.html` and `/_bridge/requester.js`.

  ```text
  Cross-Origin-Resource-Policy: cross-origin
  Cross-Origin-Embedder-Policy: require-corp
  ```

- restrict `/_bridge/bridge.html` and `/_bridge/provider.html` to the VM page:

  ```text
  Content-Security-Policy: frame-ancestors https://low.land
  ```

- restrict `/_bridge/requester.html` to the numbered guest origins which embed
  it (a `low.land`-only rule here would break cold navigation):

  ```text
  Content-Security-Policy: frame-ancestors https://*.localhost.low.land
  ```

`index.html` and `/_bridge_sw.js` should be served with `Cache-Control: no-cache`
so bridge rollouts and service-worker update checks do not retain old protocol
code. JavaScript responses must use a JavaScript MIME type.

The VM page must remain same-site with the bridge family. Copy or bundle
`apps/bridge-site/client.js` into that page and call `serveGuest` once its
router has the guest’s DHCP address:

```js
import { fetchToHttp } from "lowland/network";
import { serveGuest } from "./bridge-client.js";

serveGuest({
  hub: "https://hub.localhost.low.land",
  fetch: (port) => fetchToHttp(({ signal }) => router.connect(address, { port, signal })),
});
```

Hosting, DNS, certificate provisioning, and header configuration deliberately
remain outside this repository.
