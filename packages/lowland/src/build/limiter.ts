// SPDX-License-Identifier: MIT

export function limiter(count: number, failure?: AbortController) {
  if (!Number.isSafeInteger(count) || count < 1)
    throw new RangeError("jobs must be a positive integer");
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running < count) running++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } catch (error) {
      // Cancel before releasing the slot, so a queued step can't start.
      failure?.abort(error);
      throw error;
    } finally {
      const next = waiting.shift();
      if (next) next(); // Transfer the slot directly to the next waiter.
      else running--;
    }
  };
}
