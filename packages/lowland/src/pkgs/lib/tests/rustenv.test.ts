// SPDX-License-Identifier: MIT

import assert from "node:assert/strict";
import test from "node:test";
import { fixture } from "../../../../test/pkgs/fixture.ts";
import { boot } from "../../../../test/pkgs/guest.ts";
import { lib } from "../../index.ts";

const LIB = `/// Adds two numbers.
///
/// \`\`\`
/// assert_eq!(app::add(1, 2), 3);
/// \`\`\`
///
/// \`\`\`
/// assert_eq!(app::add(1, 1), 3, "the documentation is wrong");
/// \`\`\`
pub fn add(a: u32, b: u32) -> u32 {
    a.checked_add(b).expect("too large")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn adds() {
        assert_eq!(add(2, 2), 4);
    }

    #[test]
    fn fails() {
        println!("printed first");
        assert_eq!(add(2, 2), 5);
    }

    #[test]
    #[should_panic(expected = "too large")]
    fn overflows() {
        add(u32::MAX, 1);
    }

    #[test]
    fn returns_an_error() -> Result<(), std::num::ParseIntError> {
        "7".parse::<u32>().map(|_| ())
    }
}
`;

test("cargo test runs every test, and reports the ones that fail", async (t) => {
  const { options } = await fixture(t);
  const guest = await boot(t, lib.rustenv(), options, { cpus: 4 });
  await guest.sh("mkdir -p /root && cargo new --quiet --lib app");
  await guest.fs.writeTextFile("/tmp/app/src/lib.rs", LIB);
  await guest.fs.mkdir("/tmp/app/tests");
  await guest.fs.writeTextFile(
    "/tmp/app/tests/public.rs",
    "#[test]\nfn adds() {\n    assert_eq!(app::add(1, 2), 3);\n}\n",
  );
  const { status, stdout, stderr } = await guest.run(["cargo", "test", "--no-fail-fast"], {
    cwd: "/tmp/app",
  });
  const output = new TextDecoder().decode(stdout);
  const errors = new TextDecoder().decode(stderr);
  assert.equal(status.code, 101, output + errors);
  // The tests in the library, then those in tests, then the documentation's.
  assert.match(output, /^test tests::adds \.\.\. ok$/m, output + errors);
  assert.match(output, /^test tests::fails \.\.\. FAILED$/m);
  assert.match(output, /^test tests::overflows - should panic \.\.\. ok$/m);
  assert.match(output, /^test tests::returns_an_error \.\.\. ok$/m);
  assert.match(output, /printed first[\s\S]*left: 4\n +right: 5/);
  assert.match(output, /^test result: FAILED\. 3 passed; 1 failed;/m);
  assert.match(output, /^test adds \.\.\. ok$/m);
  assert.match(output, /^test src\/lib\.rs - add \(line 3\) \.\.\. ok$/m);
  assert.match(output, /^test src\/lib\.rs - add \(line 7\) \.\.\. FAILED$/m);
  assert.match(output, /the documentation is wrong/);
});
