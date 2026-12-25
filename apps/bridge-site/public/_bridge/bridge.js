// @ts-check
// The worker script sits at the root (not under /_bridge/) because a worker
// can only claim its script's directory as scope without extra headers.
//
// Don't await at the top level here. If the embedder removes this frame during
// one, Safari 26 retries the module for ever and freezes the whole page.
/** @type {ServiceWorkerRegistration | undefined} */
let registration;
navigator.serviceWorker
  .register("/_bridge_sw.js", { scope: "/" })
  .then(() => navigator.serviceWorker.ready)
  .then((ready) => {
    registration = ready;
    announce();
  });

// The VM page (serveGuest) is our only legitimate embedder. Pin its origin from
// the first message it sends and refuse anything else, so a hostile same-site
// page can't replace this worker's port. A frame-ancestors CSP naming the VM
// origin is the production backstop (see the hosting contract in readme.md).
/** @type {string | null} */
let embedder = null;

// Held for as long as this frame exists. Every other sign that the VM page has
// gone can get lost: Firefox drops messages from a tab that is closing.
const lock = "bridge:" + crypto.randomUUID();
void navigator.locks.request(lock, () => new Promise(() => {}));

function announce() {
  const worker = registration?.active;
  if (!worker) return;
  if (worker.state === "activated") {
    window.parent.postMessage({ type: "bridge:ready", lock }, embedder ?? "*");
  } else {
    worker.addEventListener("statechange", announce, { once: true });
  }
}

navigator.serviceWorker.addEventListener("controllerchange", announce);

navigator.serviceWorker.addEventListener("message", ({ data }) => {
  if (data?.type === "bridge:need-port") announce();
});

window.addEventListener("message", ({ data, source, origin, ports }) => {
  if (source !== window.parent) return;
  if (embedder === null) embedder = origin;
  else if (origin !== embedder) return;
  if (data?.type !== "bridge:port") return;
  registration?.active?.postMessage({ type: "bridge:port" }, [...ports]);
});
