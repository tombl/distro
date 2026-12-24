// SPDX-License-Identifier: MIT
/**
 * Waits for `work`, but no longer than `signal`: false means the signal
 * aborted first, and whatever became of the work is ignored.
 */
export async function finishes_before(signal, work) {
    const { promise: aborted, resolve } = Promise.withResolvers();
    const abort = () => resolve(false);
    if (signal.aborted)
        abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
        return await Promise.race([aborted, work.then(() => true)]);
    }
    catch (error) {
        if (signal.aborted)
            return false;
        throw error;
    }
    finally {
        signal.removeEventListener("abort", abort);
    }
}
