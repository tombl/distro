// SPDX-License-Identifier: MIT

/** Returns a function that runs tasks, at most `count` of them at a time. */
export function limiter(count: number) {
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError(`expected a positive number of tasks, not ${count}`);
  let free = count;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      // The next task takes over this one's place.
      const next = waiting.shift();
      if (next) next();
      else free++;
    }
  };
}
