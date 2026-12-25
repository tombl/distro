// How the demo's guest reaches the web: the page's own fetch(), without some of
// the headers that the guest's programs add. For the demo only.
//
// A page may send such a header to another origin only after an OPTIONS request
// allows it. Firefox asks for User-Agent too; Chromium sends its own instead.
//
// registry.npmjs.org answers OPTIONS with a 404 without any Access-Control
// header, so the browser refuses every one of npm's headers. Without them there
// is no OPTIONS request, and the registry's answer is the same.
const NPM = [
  "npm-auth-type",
  "npm-command",
  "npm-scope",
  "npm-session",
  "pacote-integrity",
  "pacote-pkg-id",
  "pacote-req-type",
  "pacote-version",
  // Of a cached answer. Without them the registry sends it again in full.
  "if-modified-since",
  "if-none-match",
];

export function guestFetch(request) {
  const { host } = new URL(request.url);
  request.headers.delete("user-agent");
  if (host === "registry.npmjs.org") {
    // Without its credentials a request would look anonymous, not refused.
    if (request.headers.has("authorization")) {
      const error = new Error("The demo cannot send npm credentials to " + host);
      console.error(error);
      throw error;
    }
    for (const name of NPM) request.headers.delete(name);
  }
  return fetch(request);
}
