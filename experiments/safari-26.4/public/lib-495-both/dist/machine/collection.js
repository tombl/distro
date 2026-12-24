// SPDX-License-Identifier: MIT
/** Polls at this distance let a collection that is under way finish. */
const FIRST_MS = 20;
/** How many of them a thread makes once it sleeps. */
const FIRST_POLLS = 3;
/** Then the distance doubles, in case the collection takes longer, up to this. */
const LAST_MS = 5000;
/**
 * Keeps threads that sleep from stopping WebKit's garbage collector.
 *
 * All workers of a page share the threads that mark for it. A worker that sleeps
 * in the middle of its own collection keeps them, and any collection that waits
 * for them never ends: another worker then hangs in new WebAssembly.Memory(), or
 * the page in a collection by timer. While a worker runs WebAssembly, only an
 * allocation in JavaScript polls its collection, and so lets it go on.
 *
 * Returns the kernel's next_wait_ms for one worker. It polls when the last poll
 * is long enough ago, whatever woke the thread, and never lets it sleep for good.
 */
export function collection_polls(now) {
    // The buffer is the allocation that polls. A minifier would remove it if
    // nothing used it, so it holds the time of the poll.
    const poll = (time) => new Float64Array(new ArrayBuffer(512)).fill(time);
    let last = poll(-Infinity);
    let polls = 0;
    return (waits) => {
        if (waits === 0)
            polls = 0;
        const time = now();
        if (time - last[0] >= FIRST_MS) {
            last = poll(time);
            if (waits > 0)
                polls++;
        }
        const distance = Math.min(FIRST_MS * 2 ** Math.max(0, polls - FIRST_POLLS + 1), LAST_MS);
        return Math.max(1, Math.ceil(last[0] + distance - time));
    };
}
