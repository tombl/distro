// SPDX-License-Identifier: MIT

import * as os from "qjs:os";
import * as std from "qjs:std";

// This module is both sides.
const { parent } = os.Worker;
if (parent) {
  parent.onmessage = ({ data }) => {
    parent.postMessage({ answer: data.value * 2 });
    parent.onmessage = null;
  };
} else {
  const worker = new os.Worker("/worker.mjs");
  worker.onmessage = ({ data }) => {
    worker.onmessage = null;
    std.out.puts(data.answer === 42 ? "ok\n" : "wrong answer\n");
  };
  worker.postMessage({ value: 21 });
}
