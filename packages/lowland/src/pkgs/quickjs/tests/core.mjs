// SPDX-License-Identifier: MIT

import * as os from "qjs:os";
import * as std from "qjs:std";

function equal(actual, expected) {
  if (actual !== expected) throw new Error(`${actual} is not ${expected}`);
}

function thrown(run) {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing thrown");
}

class Animal {
  constructor(name) {
    this.name = name;
  }
  speak() {
    return `${this.name} makes a sound`;
  }
}
class Dog extends Animal {
  speak() {
    return `${super.speak()}: woof`;
  }
}
equal(new Dog("Rex").speak(), "Rex makes a sound: woof");
equal(2n ** 64n * 2n, 36893488147419103232n);
equal((0.1 + 0.2).toString(), "0.30000000000000004");
equal("a1b22".replace(/\d+/g, (digits) => `<${digits}>`), "a<1>b<22>");
equal(JSON.stringify(JSON.parse('{"a":[1,{"b":null}]}')), '{"a":[1,{"b":null}]}');
equal(thrown(() => JSON.parse("{ not json")) instanceof SyntaxError, true);
const recurse = () => recurse();
equal(thrown(recurse) instanceof RangeError, true);

const file = std.open("/tmp/lines", "w");
file.puts("one\ntwo\n");
file.close();
equal(std.loadFile("/tmp/lines"), "one\ntwo\n");

// 60 MB, which takes more than the default 256 MiB.
const row = '{"id": 12345, "v": [1, 2]}, ';
const large = std.open("/tmp/large", "w");
large.puts("[");
for (let i = 0; i < 50; i++) large.puts(row.repeat(43_000));
large.puts("0]");
large.close();
equal(JSON.parse(std.loadFile("/tmp/large")).length, 2_150_001);

const later = await Promise.all([Promise.resolve(20), 1]);
equal(later[0] + later[1], 21);
equal(await new Promise((resolve) => os.setTimeout(() => resolve("fired"), 20)), "fired");

std.out.puts("ok\n");
