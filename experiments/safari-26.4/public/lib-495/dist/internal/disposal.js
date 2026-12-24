// SPDX-License-Identifier: MIT
/// <reference lib="esnext.disposable" preserve="true" />
// Safari before 27.3 and Firefox before 141 lack both symbols. The registered
// ones are what esbuild's `using` falls back to there. TypeScript's throws, so
// this package closes what it opens with the functions below instead.
export const dispose = Symbol.dispose ?? Symbol.for("Symbol.dispose");
export const asyncDispose = Symbol.asyncDispose ?? Symbol.for("Symbol.asyncDispose");
/** Runs `body` and then closes `resource`, as `await using` does. */
export async function closing(resource, body) {
    let failure;
    try {
        return await body(resource);
    }
    catch (error) {
        failure = { error };
        throw error;
    }
    finally {
        await close_after(resource, failure);
    }
}
/** Closes `resource`, keeping an earlier failure when that fails too. */
export async function close_after(resource, failure) {
    try {
        await resource.close();
    }
    catch (error) {
        if (!failure)
            throw error;
        const message = "An error was suppressed during disposal.";
        if (typeof SuppressedError === "function") {
            throw new SuppressedError(error, failure.error, message);
        }
        throw Object.assign(new Error(message), {
            name: "SuppressedError",
            error,
            suppressed: failure.error,
        });
    }
}
