// SPDX-License-Identifier: MIT

import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { busybox, git, lib } from "../../index.ts";
import { host } from "../../../build/index.ts";

// It reads a packed repository's references and its commit graph.
const probe = lib.pkg(() => ({
  name: "gix-file-probe",
  version: "0.1.0",
  ...lib.cargo(
    host(
      new URL("../../../../../../distro/by-name/rust-cli-matrix/gix-file-probe/", import.meta.url),
    ),
  ),
}));

test("the gix crates read files that they map elsewhere", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.install(busybox(), git(), probe()), options);
  await guest.sh(`
    git init -q repo && cd repo
    git config user.name Test && git config user.email test@example.com
    echo tracked > tracked
    git add . && git commit -qm initial
    git pack-refs --all
    git commit-graph write --reachable
    gix-file-probe .git
  `);
});
