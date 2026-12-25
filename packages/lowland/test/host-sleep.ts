// SPDX-License-Identifier: MIT

// Loaded with --import, so it also runs in the machine's workers. A host that
// sleeps stops performance.now() but not Date.now(), so to a guest, a jump in
// Date.now() is the same thing.

const slept_at = Number(process.env["SLEEP_AT"]);
const now = Date.now;
Date.now = () => (now() < slept_at ? now() : now() + 3_600_000);
