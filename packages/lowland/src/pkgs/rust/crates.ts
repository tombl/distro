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
  /** The names of patches beside this file, in order. */
  readonly patches: readonly string[];
}

/** Crates that need changes on this platform, by the versions they were checked with. */
export const PORTS: readonly Port[] = [
  {
    name: "libc",
    version: "0.2.192",
    checksum: "8cccbe505377e09edd634cc071be482879f2a2c6e8503a71693da34dba924308",
    patches: ["libc"],
  },
];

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
