// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { tree } from "../../../build/index.ts";
import { busybox, clang, cmake, lib, make, ninja } from "../../index.ts";

const brotli = lib.source({
  url: "https://github.com/google/brotli/archive/refs/tags/v1.2.1.tar.gz",
  integrity: "sha256-mNNdEaeNxFOuu30Qw3SPP3P/eMgmfA3Gl7hjH2e/fo8=",
});

test("cmake configures, builds, tests and installs a project", async (t) => {
  const { options } = await fixture(t);
  const root = tree({
    "/": lib.install(busybox(), clang(), cmake(), make(), ninja()),
    "/src/brotli": brotli,
  });
  const guest = await boot(t, root, options, { cpus: 4 });
  assert.match(await guest.text(["cmake", "--version"]), /^cmake version 4\./);

  await t.test("Brotli, with Ninja", async () => {
    const log = await guest.sh(`
      cmake -G Ninja -S /src/brotli -B build -DCMAKE_BUILD_TYPE=Release \\
        -DCMAKE_INSTALL_PREFIX=/tmp/installed
      cmake --build build
      ctest --test-dir build -j 4
      cmake --install build
    `);
    assert.match(log, /100% tests passed(, 0 tests failed)? out of [1-9]\d+/);
    // "hello" from another machine's brotli, which stored it uncompressed.
    const output = await guest.sh(`
      printf '\\013\\002\\200hello\\003' | installed/bin/brotli -d
      echo
      seq 20000 > numbers
      installed/bin/brotli -q 9 numbers -o numbers.br
      [ $(stat -c %s numbers.br) -lt $(($(stat -c %s numbers) / 3)) ]
      installed/bin/brotli -dc numbers.br | cmp - numbers
      ninja -C build -n | tail -1
    `);
    assert.equal(output, "hello\nninja: no work to do.\n");
  });

  await t.test("a C++ project with makefiles and a generated source", async () => {
    await guest.fs.mkdir("/tmp/app");
    await guest.fs.writeTextFile(
      "/tmp/app/CMakeLists.txt",
      `cmake_minimum_required(VERSION 3.20)
project(app CXX)
find_package(Threads REQUIRED)
add_executable(generate generate.cc)
add_custom_command(OUTPUT value.h COMMAND generate > value.h)
add_library(value STATIC value.cc \${CMAKE_CURRENT_BINARY_DIR}/value.h)
target_include_directories(value PRIVATE \${CMAKE_CURRENT_BINARY_DIR})
add_executable(app main.cc)
target_link_libraries(app value Threads::Threads)
`,
    );
    for (const [name, text] of [
      ["generate.cc", '#include <iostream>\nint main() { std::cout << "#define VALUE 42\\n"; }\n'],
      ["value.cc", '#include "value.h"\nint value() { return VALUE; }\n'],
      [
        "main.cc",
        `#include <iostream>
#include <thread>
int value();
int main() { std::thread([] { std::cout << value() << "\\n"; }).join(); }
`,
      ],
    ] as const)
      await guest.fs.writeTextFile(`/tmp/app/${name}`, text);
    await guest.sh('cmake -G "Unix Makefiles" -S app -B app/build && cmake --build app/build -j 4');
    assert.equal(await guest.text(["/tmp/app/build/app"]), "42\n");
  });

  await t.test("scripts that run programs", async () => {
    await guest.fs.writeTextFile(
      "/tmp/run.cmake",
      `execute_process(COMMAND printf "b\\\\na\\\\n" COMMAND sort COMMAND tr "\\\\n" " " OUTPUT_VARIABLE piped)
execute_process(COMMAND pwd WORKING_DIRECTORY /usr/bin OUTPUT_VARIABLE dir OUTPUT_STRIP_TRAILING_WHITESPACE)
execute_process(COMMAND sh -c "echo oops >&2; exit 3" RESULT_VARIABLE code ERROR_VARIABLE err OUTPUT_QUIET)
execute_process(COMMAND no-such-program RESULT_VARIABLE missing)
execute_process(COMMAND sleep 60 TIMEOUT 1 RESULT_VARIABLE late)
cmake_policy(SET CMP0153 OLD)
exec_program(sh /usr ARGS -c "'pwd; exit 4'" OUTPUT_VARIABLE old RETURN_VALUE old_code)
file(WRITE result "\${piped}|\${dir}|\${code}|\${err}|\${missing}|\${late}|\${old}|\${old_code}")
`,
    );
    assert.equal(
      await guest.sh("cmake -P run.cmake 2>/dev/null; cat result"),
      "a b |/usr/bin|3|oops\n|no such file or directory|Process terminated due to timeout|/usr|4",
    );
  });
});
