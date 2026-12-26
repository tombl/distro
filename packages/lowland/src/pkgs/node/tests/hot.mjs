// SPDX-License-Identifier: MIT
// Prints a checksum of what a few functions return while they become hot, are
// optimized, and then get arguments that the optimized code wasn't made for.

let sum = 0;
const mix = (value) => {
  const text = String(value);
  for (let i = 0; i < text.length; i++) sum = (Math.imul(sum, 31) + text.charCodeAt(i)) >>> 0;
};

class Point {
  constructor(x, y) {
    this.x = x;
    this.y = y;
  }
  plus(other) {
    return new Point(this.x + other.x, this.y + other.y);
  }
}
const add = (a, b) => a.plus(b);
const pick = (list, i) => list[i];
const guarded = (f, x) => {
  try {
    return f(x);
  } catch (error) {
    return error.message;
  }
};
const odd = (x) => {
  if (x % 1000 === 999) throw new Error(`odd ${x}`);
  return x * 0.5;
};

let point = new Point(0, 0);
const list = [1, 2.5, "three", null];
for (let i = 0; i < 200000; i++) {
  point = add(point, new Point(1, i & 7));
  mix(guarded(odd, i));
  if (i % 1000 === 0) mix(pick(list, (i / 1000) % 5));
}
mix(point.x);
mix(point.y);
mix(add(new Point("a", 1.5), new Point("b", -0)).x);
mix(guarded(add, null));
mix(pick("text", 2));
console.log(sum.toString(16).padStart(8, "0"));
