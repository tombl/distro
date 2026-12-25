const q = new URL(location).searchParams;

async function answer() {
  const root = await navigator.storage.getDirectory();
  const file = await (await root.getFileHandle("page.html")).getFile();
  let body = file;
  if (q.get("body") === "buffer") body = await file.arrayBuffer();
  if (q.get("body") === "blob") body = new Blob([await file.arrayBuffer()]);
  const wait = Number(q.get("wait"));
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
  const headers = { "Content-Type": "text/html" };
  if (q.get("coop") !== "0") headers["Cross-Origin-Opener-Policy"] = "same-origin";
  // Make the garbage collector run after the reply is handed over, while the page changes process.
  if (q.get("gc") === "1") setTimeout(makeGarbage, 0, performance.now() + 150);
  return new Response(body, { headers });
}

let garbage;
function makeGarbage(until) {
  const slice = performance.now() + 10;
  while (performance.now() < slice) garbage = Array.from({ length: 10000 }, () => ({}));
  garbage = undefined;
  if (performance.now() < until) setTimeout(makeGarbage, 0, until);
}

self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).pathname === "/page") event.respondWith(answer());
});
