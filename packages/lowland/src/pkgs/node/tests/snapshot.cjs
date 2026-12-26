// SPDX-License-Identifier: MIT

// Builds its state for `node --build-snapshot`, with a regular expression that
// is hot enough to be compiled. The process that starts from it prints it.
const { startupSnapshot } = require("node:v8");

const pair = /(\w+)-(\w+)/;
let matches = 0;
for (let i = 0; i < 20_000; i++) if (pair.test(`left${i}-right`)) matches++;

startupSnapshot.setDeserializeMainFunction(() => {
  console.log(matches, "left-right".replace(pair, "$2-$1"));
});
