// SPDX-License-Identifier: MIT
import { createHash, verify } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { members, tar } from "./archive.ts";

const base = "https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/";
const key = "alpine-devel@lists.alpinelinux.org-6165ee59.rsa.pub";
const pem = await readFile(new URL(key, import.meta.url));
const roots =
  "clang22 llvm22 lld22 make busybox-binsh isl26 g++ rsync perl bash sed findutils coreutils cmake python3 samurai linux-headers tar gzip patch".split(
    " ",
  );
async function download(url: string) {
  for (let n = 0; ; n++)
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw Error(url + " " + res.status);
      return Buffer.from(await res.arrayBuffer());
    } catch (e) {
      if (n >= 3) throw e;
    }
}
const index = members(await download(base + "APKINDEX.tar.gz"));
const sig = [...tar(index[0]!.data)].find((e) => e.name === ".SIGN.RSA." + key);
if (index.length !== 2 || !sig || !verify("RSA-SHA1", index[1]!.raw, pem, sig.body))
  throw Error("bad index signature");
const text = [...tar(index[1]!.data)].find((e) => e.name === "APKINDEX")!.body.toString();
const packages = text
  .trim()
  .split("\n\n")
  .map((record) => Object.fromEntries(record.split("\n").map((line) => [line[0]!, line.slice(2)])));
const names = new Map(packages.map((p) => [p.P, p]));
const providers = new Map<string, typeof packages>();
const name = (s: string) => s.split(/[<>=~]/)[0]!;
for (const p of packages)
  for (const dep of (p.p ?? "").split(" ")) {
    if (!dep) continue;
    if (!providers.has(name(dep))) providers.set(name(dep), []);
    providers.get(name(dep))!.push(p);
  }
const selected = new Set(roots.map((dep) => names.get(dep)!));
for (const pkg of selected) {
  if (!pkg) throw Error("unknown package");
  for (const dep of (pkg.D ?? "").split(" ")) {
    if (!dep) continue;
    if (dep.startsWith("!")) throw Error("unhandled package conflict: " + dep);
    const choices = providers.get(name(dep)) ?? [];
    const provider =
      names.get(name(dep)) ??
      choices.find((p) => selected.has(p)) ??
      (choices.length === 1 ? choices[0] : undefined);
    if (!provider) throw Error(pkg.P + " needs " + dep + " (" + choices.map((p) => p.P) + ")");
    // Only the subset used by this repository snapshot.
    const range = dep.slice(name(dep).length);
    if (range) {
      if (name(dep) !== provider.P) throw Error("unhandled virtual version: " + dep);
      if (range.startsWith(">=")) {
        const numbers = (v: string) => {
          if (!/^\d+(?:\.\d+)*(?:-r\d+)?$/.test(v)) throw Error("unsupported version " + v);
          const [version, revision] = v.split("-r");
          const fields = version!.split(".").map(Number);
          if (fields.length > 3) throw Error(v);
          return [fields[0]!, fields[1] ?? 0, fields[2] ?? 0, Number(revision ?? 0)];
        };
        const min = numbers(range.slice(2));
        const got = numbers(provider.V!);
        if (
          got.length !== min.length ||
          (got.map((n, i) => n - min[i]!).find((x) => x !== 0) ?? 0) < 0
        )
          throw Error(dep);
      } else if (range !== "=" + provider.V) throw Error(dep);
    }
    selected.add(provider);
  }
}
const queue = [...selected].sort((a, b) => (a.P! < b.P! ? -1 : 1));
const pins = [];
async function pin(pkg: (typeof packages)[number]) {
  const url = base + pkg.P + "-" + pkg.V + ".apk";
  const bytes = await download(url);
  const parts = members(bytes);
  const info = [...tar(parts[1]!.data)].find((e) => e.name === ".PKGINFO")!.body.toString();
  if (
    parts.length !== 3 ||
    bytes.length !== Number(pkg.S) ||
    pkg.C !== "Q1" + createHash("sha1").update(parts[1]!.raw).digest("base64") ||
    !info
      .split("\n")
      .includes("datahash = " + createHash("sha256").update(parts[2]!.raw).digest("hex"))
  )
    throw Error("APK disagrees with signed index: " + url);
  console.error(pkg.P);
  return { url, hash: "sha256-" + createHash("sha256").update(bytes).digest("base64") };
}
for (let i = 0; i < queue.length; i += 5)
  pins.push(...(await Promise.all(queue.slice(i, i + 5).map(pin))));
await writeFile(new URL("alpine.lock.json", import.meta.url), JSON.stringify(pins, null, 2) + "\n");
