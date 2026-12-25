import type { NetworkOptions } from "./network.ts";
/**
 * Creates networking that translates one plaintext guest HTTP/1 exchange per
 * TCP connection into an HTTPS `Request`. The required callback controls the
 * Fetch implementation and its platform policy; ambient `fetch` is never used.
 */
export declare function hostFetchNetwork(options: {
    fetch(request: Request): Response | PromiseLike<Response>;
}): NetworkOptions;
