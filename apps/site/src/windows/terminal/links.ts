// SPDX-License-Identifier: MIT
// A guest server's public address differs from this page's only by port. On
// other hosts, such as a native run, the browser reaches localhost directly.
export function link_target(link: string, page: Pick<Location, "protocol" | "hostname" | "port">) {
  const url = new URL(link);
  const family = /^\d+(\.[a-z][^.]*\..+)$/.exec(page.hostname)?.[1];
  if (
    family &&
    url.protocol === "http:" &&
    ["localhost", "127.0.0.1", "0.0.0.0"].includes(url.hostname)
  ) {
    const port = url.port || "80";
    url.protocol = page.protocol;
    url.hostname = port + family;
    url.port = page.port;
  }
  return url.href;
}
