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
  "chrono",
  "console",
  "criterion",
  "dirs",
  "filetime",
  "gix-config-value",
  "indicatif",
  "instant",
  "is_executable",
  "mio",
  "page_size",
  "rpassword",
  "rtoolbox",
  "slug",
  "sysinfo",
  "tokio",
  "whoami",
]);

/** Whether a crate's tests for WebAssembly mean a web page, see `UNPACK` in cargo.ts. */
export const for_web = ({ name }: Crate): boolean => WEB.has(name);

// Crates that need changes on this platform, by the versions they were checked
// with. The gix crates and grep-searcher read files here instead of mapping them, and libc has
// this platform's types. Those in WEB are here for the guest's cargo, which
// prefers these versions.
const PORTS: readonly Port[] = [
  {
    name: "chrono",
    version: "0.4.31",
    checksum: "7f2c685bad3eb3d45a01354cedb7d5faa66194d1d58ba6e267a8de788f79db38",
  },
  {
    name: "console",
    version: "0.15.7",
    checksum: "c926e00cc70edefdc64d3a5ff31cc65bb97a3460097762bd23afb4d8145fccf8",
  },
  {
    name: "console",
    version: "0.15.11",
    checksum: "054ccb5b10f9f2cbf51eb355ca1d05c2d279ce1804688d0db74b4733a5aeafd8",
  },
  {
    name: "console",
    version: "0.16.2",
    checksum: "03e45a4a8926227e4197636ba97a9fc9b00477e9f4bd711395687c5f0734bec4",
  },
  {
    name: "console",
    version: "0.16.3",
    checksum: "d64e8af5551369d19cf50138de61f1c42074ab970f74e99be916646777f8fc87",
  },
  {
    name: "console",
    version: "0.16.4",
    checksum: "4fe5f465a4f6fee88fad41b85d990f84c835335e85b5d9e6e63e0d06d28cba7c",
  },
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
    version: "0.37.1",
    checksum: "7f675d0df484a7f6a47e64bd6f311af489d947c0323b0564f36d14f3d7762abb",
    patches: ["gix-commitgraph"],
  },
  {
    name: "gix-commitgraph",
    version: "0.42.0",
    checksum: "60b53b700d2a506cf98075099df1fcc0558265cbb47fd86bc6d03c231e4bd72a",
    patches: ["gix-commitgraph-0.42"],
  },
  {
    name: "gix-commitgraph",
    version: "0.43.0",
    checksum: "cf9c1d5c9411f84b5e61edff9190542bec56e56d7643dd282c6c8befc9d7e80c",
    patches: ["gix-commitgraph-0.42"],
  },
  {
    name: "gix-index",
    version: "0.53.0",
    checksum: "36d45f82ec5a4d7542ea595e9ad16e03e26c8cb4f221e5bc9fcdcf469f63a681",
    patches: ["gix-index"],
  },
  {
    name: "gix-index",
    version: "0.58.0",
    checksum: "06bfc736774a623307eda890c918d308ef5acd37402bde2d6768fccb1f6ecb5d",
    patches: ["gix-index-0.58"],
  },
  {
    name: "gix-index",
    version: "0.59.0",
    checksum: "0dd26a69f9f1dc3d41140472d1494cde938a34a5ace620c2945df99a4317b628",
    patches: ["gix-index-0.58"],
  },
  {
    name: "gix-odb",
    version: "0.82.0",
    checksum: "7fadc59f6fa0f9dd445eceee61060a2b59ca557f48da9fc677f567db535b782a",
    patches: ["gix-odb"],
  },
  {
    name: "gix-odb",
    version: "0.87.0",
    checksum: "941b5b99fed282a5b05b54ea486c36c76b558afe151e6804c3acdd5c8f3c3459",
    patches: ["gix-odb-0.87"],
  },
  {
    name: "gix-odb",
    version: "0.88.0",
    checksum: "aa609d917320d748466e5be7f65243cdbb42f94eedc3d041d5ee3549d42c6c8e",
    patches: ["gix-odb-0.87"],
  },
  {
    name: "gix-pack",
    version: "0.72.0",
    checksum: "ca3e7f1726cd2c0cd1cf1fc20be8a8e623f0b163f1f8d6fc836cfb9bc8cd758b",
    patches: ["gix-pack"],
  },
  {
    name: "gix-pack",
    version: "0.77.0",
    checksum: "e2ef461798b1e6cb652192c69dfc9658dfc1bab457ef812dd1ab85d75104cbef",
    patches: ["gix-pack-0.77"],
  },
  {
    name: "gix-pack",
    version: "0.78.0",
    checksum: "d73ec40dd101c3fd10f83037e354ee4ac200f81cd45c39e63d517d3fc03a186a",
    patches: ["gix-pack-0.78", "gix-pack-0.77"],
  },
  {
    name: "gix-ref",
    version: "0.65.0",
    checksum: "9bbfbce1dfd7d7f8469ddef6d3518376aff664348f153cbe0fc3e58ef993d24e",
    patches: ["gix-ref"],
  },
  {
    name: "gix-ref",
    version: "0.69.1",
    checksum: "68686e4697b9cd15d1b152ef51df870513210ed22938eacc13b3672b76035f13",
    patches: ["gix-ref-0.69"],
  },
  {
    name: "gix-ref",
    version: "0.70.0",
    checksum: "f83eab15f4e13abd04d85b9e1e90f42d6590bdac03e1c2fa244423549b93bee7",
    patches: ["gix-ref-0.69"],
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
    version: "0.2.177",
    checksum: "2874a2af47a2325c2001a6e6fad9b16a53b802102b528163885171cf92b15976",
    patches: ["libc-0.2.177", "libc"],
  },
  {
    name: "libc",
    version: "0.2.180",
    checksum: "bcc35a38544a891a5f7c865aca548a982ccb3b8650a5b06d0fd33a10283c56fc",
    patches: ["libc-0.2.180", "libc"],
  },
  {
    name: "libc",
    version: "0.2.182",
    checksum: "6800badb6cb2082ffd7b6a67e6125bb39f18782f793520caee8cb8846be06112",
    patches: ["libc-0.2.182", "libc"],
  },
  {
    name: "libc",
    version: "0.2.186",
    checksum: "68ab91017fe16c622486840e4c83c9a37afeff978bd239b5293d61ece587de66",
    patches: ["libc-0.2.186", "libc"],
  },
  {
    name: "libc",
    version: "0.2.189",
    checksum: "3eaf3ede3fee6db1a4c2ee091bf8a8b4dccdc6d17f656fb07896ee72867612f2",
    patches: ["libc-0.2.189", "libc"],
  },
  {
    name: "libc",
    version: "0.2.192",
    checksum: "8cccbe505377e09edd634cc071be482879f2a2c6e8503a71693da34dba924308",
    patches: ["libc-0.2.192", "libc"],
  },
  {
    name: "libgit2-sys",
    version: "0.18.0+1.9.0",
    checksum: "e1a117465e7e1597e8febea8bb0c410f1c7fb93b1e1cddf34363f8390367ffec",
    patches: ["libgit2-sys"],
  },
  {
    name: "libgit2-sys",
    version: "0.18.5+1.9.4",
    checksum: "005d6ae6eac1912906073e069f7db60b1fa98e052a68227824afe3e3a1c59ca2",
    patches: ["libgit2-sys"],
  },
  {
    name: "libgit2-sys",
    version: "0.18.7+1.9.6",
    checksum: "23c7391e4b9f4ffab1a624223cc1d7385ff9a678f490768add717de7ea2f4d89",
    patches: ["libgit2-sys-0.18.7"],
  },
  {
    name: "libgit2-sys",
    version: "0.18.8+1.9.7",
    checksum: "7f7c568b25d7489bc3fb2988ed69ab111d2944d2f5fec3d5c987fe545ea97b50",
    patches: ["libgit2-sys-0.18.7"],
  },
  {
    name: "libz-sys",
    version: "1.1.12",
    checksum: "d97137b25e321a73eef1418d1d5d2eda4d77e12813f8e6dead84bc52c5870a7b",
    patches: ["libz-sys"],
  },
  {
    name: "libz-sys",
    version: "1.1.23",
    checksum: "15d118bbf3771060e7311cc7bb0545b01d08a8b4a7de949198dec1fa0ca1c0f7",
    patches: ["libz-sys"],
  },
  {
    name: "libz-sys",
    version: "1.1.29",
    checksum: "85bc9657773828b90eeb625adff10eeac83cc21bbfd8e23a03eaa8a33c9e28d9",
    patches: ["libz-sys-1.1.29"],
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
    version: "1.1.1",
    checksum: "a69bcab0ad47271a0234d9422b131806bf3968021e5dc9328caf2d4cd58557fc",
  },
  {
    name: "mio",
    version: "1.2.0",
    checksum: "50b7e5b27aa02a74bac8c3f23f448f8d87ff11f92d3aac1a6ed369ee08cc56c1",
  },
  {
    name: "mio",
    version: "1.2.1",
    checksum: "02bd0af71c67b473010cbbc60715ee815645a4dc942899111f494b4b737d6fda",
  },
  {
    name: "mio",
    version: "1.2.6",
    checksum: "2cdc282e00476816b4c0672d24e3cbf09caf9fef4916d8910fd9ffcefaebdc0b",
  },
  {
    name: "object",
    version: "0.36.7",
    checksum: "62948e14d923ea95ea2c7c86c71013138b66525b86bdc08d2dcc262bdb497b87",
    patches: ["object"],
  },
  {
    name: "object",
    version: "0.37.3",
    checksum: "ff76201f031d8863c38aa7f905eca4f53abbfa15f609db4277d44cd8938f33fe",
    patches: ["object"],
  },
  {
    name: "object",
    version: "0.39.1",
    checksum: "2e5a6c098c7a3b6547378093f5cc30bc54fd361ce711e05293a5cc589562739b",
    patches: ["object-0.39.1"],
  },
  {
    name: "page_size",
    version: "0.6.0",
    checksum: "30d5b2194ed13191c1999ae0704b7839fb18384fa22e49b57eeaa97d79ce40da",
  },
  {
    name: "rand_os",
    version: "0.1.3",
    checksum: "7b75f676a1e053fc562eafbb47838d67c84801e38fc1ba459e8f180deabd5071",
    patches: ["rand_os"],
  },
  // Its patch also takes the older errno and Windows bindings that a Cargo.lock
  // with an earlier 0.38 has, so that one can move to it.
  {
    name: "rustix",
    version: "0.38.44",
    checksum: "fdb5bc1ae2baa591800df16c9ca78619bf65c0488b41b96ccec5d11220d8c154",
    patches: ["rustix-1.1.7", "rustix-0.38"],
  },
  // For linux-raw-sys 0.9, which a Cargo.lock with rustix 1.0 has.
  {
    name: "rustix",
    version: "1.0.7",
    checksum: "c71e83d6afe7ff64890ec6b71d6a69bb8a610ab78ce364b3352876bb4c801266",
    patches: ["rustix"],
  },
  {
    name: "rustix",
    version: "1.1.2",
    checksum: "cd15f8a2c5551a84d56efdc1cd049089e409ac19a3072d5037a17fd70719ff3e",
    patches: ["rustix"],
  },
  {
    name: "rustix",
    version: "1.1.3",
    checksum: "146c9e247ccc180c1f61615433868c99f3de3ae256a30a43b49f67c2d9171f34",
    patches: ["rustix"],
  },
  {
    name: "rustix",
    version: "1.1.4",
    checksum: "b6fe4565b9518b83ef4f91bb47ce29620ca828bd32cb7e408f0062e9930ba190",
    patches: ["rustix"],
  },
  // For a Cargo.lock whose libc is older than rustix 1.1.7 asks for.
  {
    name: "rustix",
    version: "1.1.5",
    checksum: "891efababe418670775f199f0d233d84843c227a0949a883ce15b37c78d6629d",
    patches: ["rustix-1.1.7"],
  },
  {
    name: "rustix",
    version: "1.1.7",
    checksum: "78fc28619c8989d5a51b5e9d2aa50debdfbb0ede0659b117f31a1bf800072f51",
    patches: ["rustix-1.1.7"],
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
    version: "0.29.11",
    checksum: "cd727fc423c2060f6c92d9534cef765c65a6ed3f428a03d7def74a8c4348e666",
  },
  {
    name: "sysinfo",
    version: "0.33.1",
    checksum: "4fc858248ea01b66f19d8e8a6d55f41deaf91e9d495246fd01368d99935c6c01",
  },
  {
    name: "sysinfo",
    version: "0.37.2",
    checksum: "16607d5caffd1c07ce073528f9ed972d88db15dd44023fa57142963be3feb11f",
  },
  {
    name: "sysinfo",
    version: "0.39.6",
    checksum: "d2071df9448915b71c4fe6d25deaf1c22f12bd234f01540b77312bb8e41361e6",
  },
  {
    name: "tar",
    version: "0.4.46",
    checksum: "3f6221d9a6003c78398e3b239969f352578258df48c8eb051caadae0015bc840",
    patches: ["tar"],
  },
  {
    name: "tokio",
    version: "1.46.1",
    checksum: "0cc3a2344dafbe23a245241fe8b09735b521110d30fcefbbd5feb1797ca35d17",
  },
  {
    name: "tokio",
    version: "1.54.1",
    checksum: "b52fd3255258d26fac7264ab5a76b53c13367136dc011d3d6ad4f8ed070396a3",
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

/**
 * The crates cargo changes in a project of the user's. Without a Cargo.lock
 * it prefers these versions to newer ones, so leave out those whose newer
 * versions need no changes.
 */
export const ported_crates: readonly Crate[] = /* @__PURE__ */ PORTS.filter(
  ({ name }) => !["chrono", "tar"].includes(name),
);
