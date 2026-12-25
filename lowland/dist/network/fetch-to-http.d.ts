import type { Network, NetworkAttachment } from "./network.ts";
/**
 * Turns a listener inside a guest into a fetch-like handler: each call opens
 * one connection, streams the request in, and resolves to a streaming
 * `Response`. One connect per call with a single attempt — a listener that is
 * not up yet rejects, and retrying is the caller's concern.
 */
export declare function guestFetchHandler(network: NetworkAttachment, options: {
    port: number;
}): (request: Request) => Promise<Response>;
export declare function guestFetchHandler(network: Network, options: {
    hostname: string;
    port: number;
}): (request: Request) => Promise<Response>;
