// Prints a checksum of what Unicode property classes match, for each code point
// up to U+1FFFF, once with the interpreter and, once hot, compiled.
let sum = 0;
for (const regexp of [/^\p{L}+$/u, /\p{Script=Greek}|\p{Nd}/u, /^[\p{Lu}--[A-Z]]$/v, /(?<!\p{P})\P{ASCII}/u, /\p{ID_Start}\p{ID_Continue}*/u])
  for (let c = 0; c < 0x20000; c++) if (regexp.test(String.fromCodePoint(c))) sum = (Math.imul(sum, 31) + c) >>> 0;
console.log(sum);
