addEventListener("install", () => skipWaiting());
addEventListener("activate", (e) => e.waitUntil(clients.claim()));
let page;
addEventListener("message", (e) => { page = e.ports[0]; });
addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (!url.pathname.startsWith("/guest/") || !page) return;
  event.respondWith((async () => {
    const { port1, port2 } = new MessageChannel();
    const answer = new Promise((resolve) => (port1.onmessage = ({ data }) => resolve(data)));
    page.postMessage({ path: url.pathname.slice(6) + url.search, method: event.request.method }, [port2]);
    const { status, headers, body, error } = await answer;
    if (error) return new Response(error, { status: 502 });
    const h = new Headers(headers); h.set("cross-origin-embedder-policy", "require-corp"); h.set("cross-origin-resource-policy", "same-origin");
    return new Response(body, { status, headers: h });
  })());
});
