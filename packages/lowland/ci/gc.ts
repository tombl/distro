#!/usr/bin/env node
// SPDX-License-Identifier: MIT

// Decides what to delete from the published build cache.
//
//   gc.ts LISTING CACHE_URL [RELEASE_COMMIT...]
//
// LISTING holds `refs`, `objects` and `manifests`, each with a line
// `<time>;<name>` per file there, as `rclone lsf --format tp` prints. Lists
// of names to delete are written beside them as `<kind>.delete`.
//
// A run on main leaves manifests/<commit>.json naming every result it used.
// Those of the last 30 days, the newest 10 and every release are kept, with
// everything they name. A result no kept manifest names loses its ref now,
// and its objects in the next collection. A build that read the ref just
// before still finds the objects. If an upload skips an object that is about
// to go, the next build to need it makes and uploads it again.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { httpStore } from "../src/build/index.ts";
import type { Hash } from "../src/build/tree.ts";
import { closure, limiter } from "./closure.ts";
import type { Manifest } from "./packages.ts";

const KEEP_DAYS = 30;
const KEEP_NEWEST = 10;

export interface Listing {
  readonly name: string;
  readonly time: number;
}

export interface Garbage {
  readonly refs: string[];
  readonly objects: string[];
  readonly manifests: string[];
  /** Objects a kept result needs that the cache has lost. */
  readonly lost: string[];
}

export async function garbage(
  cache: string,
  listing: Record<"refs" | "objects" | "manifests", readonly Listing[]>,
  releases: ReadonlySet<string>,
  now = Date.now(),
): Promise<Garbage> {
  const store = httpStore(cache);
  const slot = limiter(32);
  const newest = [...listing.manifests].sort((a, b) => b.time - a.time);
  const kept = newest.filter(
    ({ name, time }, i) =>
      i < KEEP_NEWEST ||
      now - time < KEEP_DAYS * 24 * 60 * 60 * 1000 ||
      releases.has(name.replace(/\.json$/, "")),
  );
  // Without this, a wrong URL or an empty listing would condemn everything.
  if (kept.length === 0)
    throw new Error("the cache has no manifests, so nothing is known to be used");

  const keys = new Set<Hash>();
  const records = new Set<Hash>();
  const objects = new Set<Hash>();
  await Promise.all(
    kept.map(({ name }) =>
      slot(async () => {
        const url = new URL(`manifests/${name}`, cache.endsWith("/") ? cache : `${cache}/`);
        const response = await fetch(url);
        if (!response.ok) throw new Error(`GET ${url.href}: ${response.status}`);
        const manifest = (await response.json()) as Manifest;
        for (const [key, record] of Object.entries(manifest.results)) {
          keys.add(key);
          records.add(record);
        }
        for (const hash of manifest.downloads) objects.add(hash);
      }),
    ),
  );

  // Listed refs count too, whether or not they are about to go.
  await Promise.all(
    listing.refs.map(({ name }) =>
      slot(async () => {
        records.add(listed(name, await store.getRef(name)));
      }),
    ),
  );
  const lost = new Set<Hash>();
  const present = new Set(listing.objects.map(({ name }) => name));
  const needed = await closure(
    records,
    async (hash) => (present.has(hash) ? listed(hash, await store.get(hash)) : undefined),
    (hash) => lost.add(hash),
  );
  for (const hash of needed) {
    objects.add(hash);
    if (!present.has(hash)) lost.add(hash);
  }

  return {
    refs: listing.refs.filter(({ name }) => !keys.has(name)).map(({ name }) => name),
    objects: listing.objects.filter(({ name }) => !objects.has(name)).map(({ name }) => name),
    manifests: newest.filter((manifest) => !kept.includes(manifest)).map(({ name }) => name),
    lost: [...lost],
  };
}

// Taking a listed file for a lost one would condemn everything it leads to.
function listed<T>(name: string, value: T | undefined): T {
  if (value === undefined) throw new Error(`the cache lists ${name} but doesn't serve it`);
  return value;
}

async function read_listing(path: string): Promise<Listing[]> {
  return (await readFile(path, "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [time, name] = line.split(";", 2) as [string, string];
      const parsed = Date.parse(time.replace(" ", "T"));
      if (!name || Number.isNaN(parsed)) throw new Error(`${path}: cannot read ${line}`);
      return { name, time: parsed };
    });
}

if (import.meta.main) {
  const [directory, cache, ...releases] = process.argv.slice(2);
  if (!directory || !cache) {
    console.error("usage: gc.ts LISTING CACHE_URL [RELEASE_COMMIT...]");
    process.exit(1);
  }
  const kinds = ["refs", "objects", "manifests"] as const;
  const [refs, objects, manifests] = await Promise.all(
    kinds.map((kind) => read_listing(join(directory, kind))),
  );
  const result = await garbage(
    cache,
    { refs: refs!, objects: objects!, manifests: manifests! },
    new Set(releases),
  );
  for (const [i, kind] of kinds.entries()) {
    const names = result[kind];
    await writeFile(join(directory, `${kind}.delete`), names.map((name) => `${name}\n`).join(""));
    console.log(`${kind}: deleting ${names.length} of ${[refs, objects, manifests][i]!.length}`);
  }
  for (const hash of result.lost)
    console.log(
      `::warning::${hash} is missing from the build cache; the next build to need it will replace it`,
    );
}
