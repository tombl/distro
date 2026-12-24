// SPDX-License-Identifier: MIT

import test from "node:test";
import { exec, file, host, tree } from "../../src/build/index.ts";
import { mountImage } from "../../src/erofs/index.ts";
import { bootMachine } from "../../src/machine/index.ts";
import { lib } from "../../src/pkgs/index.ts";
import { build } from "../build.ts";
import { assertPassed, probe } from "./probe.ts";

test("the clock starts at the host's time", async (t) => {
  const wallclock = await probe(t, "wallclock");
  await using machine = await bootMachine({ cpus: 1, ...wallclock });
  await assertPassed(machine, wallclock);
});

test("dropping privileges is checked and permanent", async (t) => {
  const credentials = await probe(t, "credentials");
  await using machine = await bootMachine({ cpus: 1, ...credentials });
  await assertPassed(machine, credentials);
});

test("namespaces, cgroups, overlayfs, loop devices and EROFS files sandbox a build", async (t) => {
  // A tree has no extended attributes, so write the image directly.
  const data = new TextEncoder().encode("hello from erofs\n");
  const image = mountImage(
    {
      type: "directory",
      entries: {
        hello: {
          type: "file",
          size: data.length,
          extents: [],
          tail: data,
          xattrs: { "user.origin": new TextEncoder().encode("basic-init") },
        },
      },
    },
    { segments: [], deviceTable: false },
  );
  const executor_config = await probe(t, "executor-config", {
    files: { "/image.erofs": file(image.metadata) },
  });
  await using machine = await bootMachine({ cpus: 1, ...executor_config });
  await assertPassed(machine, executor_config);
});

test("libc's limits and the kernel's ptrace headers suit 32-bit programs", async () => {
  // The files hold static assertions, so compiling them is the test.
  await build(
    exec({
      label: "headers",
      root: tree({ "/": lib.seed, "/src": host(new URL("headers", import.meta.url)) }),
      env: lib.BUILD_ENV,
      cwd: "/src",
      argv: ["sh", "-ec", "for source in *.c; do cc -fsyntax-only $source; done; touch /out"],
    }),
  );
});
