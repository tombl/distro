// Grows the memories in turn, a page at a time and without a pause, until every victim has said that
// it ends, and then for up to `after` ms more, or `most` grows, to share the room between the rounds.
onmessage = ({ data: { memories, victims, after, most } }) => {
  const flag = new Int32Array(memories[0].buffer, 0, 1);
  let grows = 0, ended = 0;
  try {
    for (;;) {
      if (!ended) {
        // Few grows before the end, to keep the room for afterwards.
        if (Atomics.load(flag, 0) === victims) ended = performance.now();
        else Atomics.wait(flag, 0, -1);
      } else if (grows >= most || performance.now() - ended > after) break;
      memories[grows % memories.length].grow(1);
      grows++;
    }
  } catch {}
  postMessage({ grows, covered: performance.now() - ended });
};
