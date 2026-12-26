// SPDX-License-Identifier: MIT

import { type Artifact, host } from "../../build/value.ts";

/** A crate on crates.io. */
export interface Crate {
  readonly name: string;
  readonly version: string;
  /** Its archive's SHA-256 in hex, as Cargo.lock has it. */
  readonly checksum: string;
}

interface Port extends Crate {
  /** The names of patches beside this file, in order. {@link WEB} crates have none. */
  readonly patches?: readonly string[];
}

// Crates that take any WebAssembly target for a web page, in every version. Their
// tests for `target_family = "wasm"` or `target_arch = "wasm32"` become
// `target_os = "unknown"`, as a page is, which leaves their code for Linux.
const WEB: ReadonlySet<string> = /* @__PURE__ */ new Set([
  "astral-reqwest-middleware",
  "astral-reqwest-retry",
  "async-channel",
  "chrono",
  "console",
  "criterion",
  "dirs",
  "event-listener",
  "event-listener-strategy",
  "filetime",
  "gix-config-value",
  "indicatif",
  "instant",
  "is_executable",
  "mio",
  "page_size",
  "reqsign",
  "reqsign-aws-core",
  "reqsign-aws-v4",
  "reqsign-azure-storage",
  "reqsign-command-execute-tokio",
  "reqsign-core",
  "reqsign-file-read-tokio",
  "reqsign-google",
  "reqsign-http-send-reqwest",
  "rpassword",
  "rtoolbox",
  "rustls-platform-verifier",
  "slug",
  "sysinfo",
  "tokio",
  "whoami",
]);

/** Whether a crate's tests for WebAssembly mean a web page, see `UNPACK` in cargo.ts. */
export const for_web = ({ name }: Crate): boolean => WEB.has(name);

/**
 * Crates that need changes on this platform, by the versions they were checked
 * with. The gix crates and grep-searcher read files here instead of mapping
 * them, and libc has this platform's types. Those in {@link WEB} are here for
 * the guest's cargo, which prefers these versions in a user's own project.
 */
export const PORTS: readonly Port[] = [
  {
    name: "console",
    version: "0.16.8",
    checksum: "dd750a4de70c5061be919fd94fc5a79d6edb134ca5c1b18e0826c8de9e4f72f3",
  },
  {
    name: "criterion",
    version: "0.8.2",
    checksum: "950046b2aa2492f9a536f5f4f9a3de7b9e2476e575e05bd6c333371add4d98f3",
  },
  // It wants a write-ahead log for its database, and here goes on without one.
  {
    name: "delta-tui",
    version: "0.1.41",
    checksum: "94e1ec2d511fc95f58595badab929a296cc424417593ad174e595aa2f99f3611",
    patches: ["delta-tui"],
  },
  {
    name: "dirs",
    version: "6.0.0",
    checksum: "c3e8aa94d75141228480295a7d0e7feb620b1a5ad9f12bc40be62411e38cce4e",
  },
  {
    name: "filetime",
    version: "0.2.29",
    checksum: "5c287a33c7f0a620c38e641e7f60827713987b3c0f26e8ddc9462cc69cf75759",
  },
  {
    name: "gix-commitgraph",
    version: "0.42.0",
    checksum: "60b53b700d2a506cf98075099df1fcc0558265cbb47fd86bc6d03c231e4bd72a",
    patches: ["gix-commitgraph"],
  },
  {
    name: "gix-commitgraph",
    version: "0.43.0",
    checksum: "cf9c1d5c9411f84b5e61edff9190542bec56e56d7643dd282c6c8befc9d7e80c",
    patches: ["gix-commitgraph"],
  },
  {
    name: "gix-index",
    version: "0.58.0",
    checksum: "06bfc736774a623307eda890c918d308ef5acd37402bde2d6768fccb1f6ecb5d",
    patches: ["gix-index"],
  },
  {
    name: "gix-index",
    version: "0.59.0",
    checksum: "0dd26a69f9f1dc3d41140472d1494cde938a34a5ace620c2945df99a4317b628",
    patches: ["gix-index"],
  },
  {
    name: "gix-odb",
    version: "0.87.0",
    checksum: "941b5b99fed282a5b05b54ea486c36c76b558afe151e6804c3acdd5c8f3c3459",
    patches: ["gix-odb"],
  },
  {
    name: "gix-odb",
    version: "0.88.0",
    checksum: "aa609d917320d748466e5be7f65243cdbb42f94eedc3d041d5ee3549d42c6c8e",
    patches: ["gix-odb"],
  },
  {
    name: "gix-pack",
    version: "0.77.0",
    checksum: "e2ef461798b1e6cb652192c69dfc9658dfc1bab457ef812dd1ab85d75104cbef",
    patches: ["gix-pack"],
  },
  {
    name: "gix-pack",
    version: "0.78.0",
    checksum: "d73ec40dd101c3fd10f83037e354ee4ac200f81cd45c39e63d517d3fc03a186a",
    patches: ["gix-pack-0.78", "gix-pack"],
  },
  {
    name: "gix-ref",
    version: "0.69.1",
    checksum: "68686e4697b9cd15d1b152ef51df870513210ed22938eacc13b3672b76035f13",
    patches: ["gix-ref"],
  },
  {
    name: "gix-ref",
    version: "0.70.0",
    checksum: "f83eab15f4e13abd04d85b9e1e90f42d6590bdac03e1c2fa244423549b93bee7",
    patches: ["gix-ref"],
  },
  {
    name: "grep-searcher",
    version: "0.1.14",
    checksum: "b9b6c14b3fc2e0a107d6604d3231dec0509e691e62447104bc385a46a7892cda",
    patches: ["grep-searcher"],
  },
  {
    name: "instant",
    version: "0.1.13",
    checksum: "e0242819d153cba4b4b05a5a8f2a7e9bbf97b6055b2a002b395c96b5ff3c0222",
  },
  {
    name: "is_executable",
    version: "1.0.6",
    checksum: "82cb6a9f675da968c63b6208c641b9dca58fc0133ae53375736b1767b0cab8bd",
  },
  {
    name: "libc",
    version: "0.2.192",
    checksum: "8cccbe505377e09edd634cc071be482879f2a2c6e8503a71693da34dba924308",
    patches: ["libc"],
  },
  {
    name: "libgit2-sys",
    version: "0.18.8+1.9.7",
    checksum: "7f7c568b25d7489bc3fb2988ed69ab111d2944d2f5fec3d5c987fe545ea97b50",
    patches: ["libgit2-sys"],
  },
  {
    name: "libz-sys",
    version: "1.1.29",
    checksum: "85bc9657773828b90eeb625adff10eeac83cc21bbfd8e23a03eaa8a33c9e28d9",
    patches: ["libz-sys"],
  },
  // The bindings for 32-bit RISC-V have the same types and values as this
  // platform's, for everything the rustix crate uses.
  {
    name: "linux-raw-sys",
    version: "0.4.15",
    checksum: "d26c52dbd32dccf2d10cac7725f8eae5296885fb5703b261f7d0a0739ec807ab",
    patches: ["linux-raw-sys-0.4"],
  },
  {
    name: "linux-raw-sys",
    version: "0.9.2",
    checksum: "6db9c683daf087dc577b7506e9695b3d556a9f3849903fa28186283afd6809e9",
    patches: ["linux-raw-sys-0.4", "linux-raw-sys-0.9"],
  },
  {
    name: "linux-raw-sys",
    version: "0.11.0",
    checksum: "df1d3c3b53da64cf5760482273a98e575c651a67eec7f77df96b5b642de8f039",
    patches: ["linux-raw-sys"],
  },
  {
    name: "linux-raw-sys",
    version: "0.12.1",
    checksum: "32a66949e030da00e8c7d4434b251670a91556f4144941d37452769c25d58a53",
    patches: ["linux-raw-sys"],
  },
  {
    name: "mio",
    version: "1.2.6",
    checksum: "2cdc282e00476816b4c0672d24e3cbf09caf9fef4916d8910fd9ffcefaebdc0b",
  },
  {
    name: "object",
    version: "0.37.3",
    checksum: "ff76201f031d8863c38aa7f905eca4f53abbfa15f609db4277d44cd8938f33fe",
    patches: ["object-0.37"],
  },
  {
    name: "object",
    version: "0.39.1",
    checksum: "2e5a6c098c7a3b6547378093f5cc30bc54fd361ce711e05293a5cc589562739b",
    patches: ["object"],
  },
  {
    name: "page_size",
    version: "0.6.0",
    checksum: "30d5b2194ed13191c1999ae0704b7839fb18384fa22e49b57eeaa97d79ce40da",
  },
  // Its patch also takes the older errno and Windows bindings that a Cargo.lock
  // with an earlier 0.38 has, so that one can move to it.
  {
    name: "rustix",
    version: "0.38.44",
    checksum: "fdb5bc1ae2baa591800df16c9ca78619bf65c0488b41b96ccec5d11220d8c154",
    patches: ["rustix", "rustix-0.38"],
  },
  // These two are for a Cargo.lock with linux-raw-sys 0.9 or 0.11.
  {
    name: "rustix",
    version: "1.0.7",
    checksum: "c71e83d6afe7ff64890ec6b71d6a69bb8a610ab78ce364b3352876bb4c801266",
    patches: ["rustix-1.1.3"],
  },
  {
    name: "rustix",
    version: "1.1.3",
    checksum: "146c9e247ccc180c1f61615433868c99f3de3ae256a30a43b49f67c2d9171f34",
    patches: ["rustix-1.1.3"],
  },
  {
    name: "rustix",
    version: "1.1.7",
    checksum: "78fc28619c8989d5a51b5e9d2aa50debdfbb0ede0659b117f31a1bf800072f51",
    patches: ["rustix"],
  },
  // It took its buffers from mmap(). They are vectors here.
  {
    name: "sapling-streampager",
    version: "0.12.0",
    checksum: "17810e56620c313aa7ee8b1ffcd6b148e84061a9f80fbc609df0495c4b4a6172",
    patches: ["sapling-streampager"],
  },
  {
    name: "sysinfo",
    version: "0.39.6",
    checksum: "d2071df9448915b71c4fe6d25deaf1c22f12bd234f01540b77312bb8e41361e6",
  },
  {
    name: "tokio",
    version: "1.55.0",
    checksum: "ecb21a858e7bdbe77dd1bc4a733743458aa1264d26f127ee7de297c57de2af1e",
  },
  // It declares a C function without its result. A WebAssembly program stops there.
  {
    name: "tree-house-bindings",
    version: "0.2.1",
    checksum: "3f1646788fe0afdbf8e191b5d0f558df7333d8857665a67053c532ec811e6086",
    patches: ["tree-house-bindings"],
  },
];

// The digits a compatible update can't change, by Cargo's rules, and the rest.
const parts = (version: string) => (version.split(/[-+]/)[0] ?? "").split(".").map(Number);

function newer_and_compatible(than: string, version: string): boolean {
  const [from, to] = [parts(than), parts(version)];
  const changed = from.findIndex((part, i) => part !== to[i]);
  // The first part that isn't zero has to stay.
  return (
    changed > from.findIndex((part) => part !== 0) && (to[changed] ?? 0) > (from[changed] ?? 0)
  );
}

/**
 * The version of a crate to use here in place of one from a Cargo.lock: the same
 * one if it needs no port, has one or no compatible version does, or else the
 * newest that does.
 */
export function ported(crate: Crate): Crate {
  if (for_web(crate)) return crate;
  let best = crate;
  for (const port of PORTS) {
    if (port.name !== crate.name) continue;
    if (port.version === crate.version) return crate;
    if (newer_and_compatible(best.version, port.version)) best = port;
  }
  const { name, version, checksum } = best;
  return { name, version, checksum };
}

/** The patches a crate from crates.io needs here, in order. */
export function crate_patches({ name, version }: Crate): Artifact[] {
  const ports = PORTS.filter((port) => port.name === name);
  const port = ports.find((port) => port.version === version);
  // It would compile, with the wrong types for this platform.
  if (name === "libc" && !port)
    throw new Error(
      `libc ${version} has no port for this platform. Change Cargo.lock to one of ` +
        ports.map(({ version }) => version).join(", "),
    );
  return (port?.patches ?? []).map((patch) =>
    host(new URL(`./patches/${patch}.patch`, import.meta.url)),
  );
}
