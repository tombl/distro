// SPDX-License-Identifier: MIT
// Prints a checksum of what regular expressions match while they become hot and
// are compiled, and how many of them were. Needs --allow-natives-syntax.

// Interpreted ones have bytecode, and the interpreter's entry as their code.
const isCompiled = new Function(
  "regexp",
  "latin1",
  "return %RegexpHasNativeCode(regexp, latin1) && !%RegexpHasBytecode(regexp, latin1)",
);
let sum = 0;
const mix = (value) => {
  const text = JSON.stringify(value) ?? "undefined";
  for (let i = 0; i < text.length; i++) sum = (Math.imul(sum, 31) + text.charCodeAt(i)) >>> 0;
};

const regexps = [
  /(\w+)\s(\w+)/,
  /^(?:(\d+)-)*(\d+)$/m,
  /(?<year>\d{4})-(?<month>\d\d)/g,
  /(?<=\$)\d+(?:\.\d\d)?(?!\d)/g,
  /(?<!-)\b[a-f]+\b/gi,
  /([a-z])\1/i,
  /(?<=(.)\1)[^]/s,
  /\s*(?:(\d+)|(["'])(.*?)\2|([-+*/]))/y,
  /[^\s@]+@[^\s@]+\.[a-z]{2,}/i,
  /(?:a*)*b|(a+)+!/,
  /^.$/gmu,
  /[\u{1f600}-\u{1f64f}]|\ud83d/gu,
  /x*?$|(?=(y))/dg,
];
const texts = [
  "the quick brown fox paid $12.50 on 2026-12-25, not $7",
  "1-22-333\n4444\n5-x\nz",
  `12 + 'a "b"' * "it's" - 3`,
  "Aa bB someone@example.com -abc FACE dead beef",
  `${"a".repeat(14)}!`,
  "\u{1f600}\n\ud83d\n\u4f60\u597d hello wide world 2026-01 aab $1\ny",
  "",
];

for (let round = 0; round < 300; round++) {
  for (const regexp of regexps) {
    for (const text of texts) {
      regexp.lastIndex = round % 3;
      const match = regexp.exec(text);
      mix([match, match?.index, match?.groups, match?.indices, regexp.lastIndex]);
      if (round % 50 !== 0) continue;
      mix([text.replace(regexp, "<$1$&>"), text.split(regexp), text.search(regexp)]);
    }
  }
}
// Deep backtracking: V8's own stack grows, and past its limit it throws.
const deep = /^(?:(a)|b)*$/;
for (const length of [10, 100000, 20000000]) {
  try {
    mix(deep.test("ab".repeat(length / 2)));
  } catch (error) {
    mix(error.name);
  }
}

let compiled = 0;
for (const regexp of regexps) {
  for (const latin1 of [true, false]) if (isCompiled(regexp, latin1)) compiled++;
}
console.log(`${sum.toString(16).padStart(8, "0")} ${compiled}/${regexps.length * 2}`);
