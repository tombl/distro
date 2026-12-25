import type { VsockConnection, VsockDevice } from "../devices/vsock.ts";
/** One strictly serial request/reply channel. Only ever held by one
 *  exchange at a time; see {@link GuestSession.exchange}. */
export interface Lane {
    write(bytes: Uint8Array): Promise<void>;
    /** Read exactly `length` bytes; a short read means the peer vanished
     *  mid-message, which is a wire violation. */
    read(length: number): Promise<Uint8Array>;
}
export declare class GuestSession {
    #private;
    /** Only `connect` calls this: the session must have passed its handshake. */
    constructor(device: VsockDevice, session: VsockConnection);
    /** One connect + handshake attempt on the session port; the veneer owns
     *  any readiness retry loop. */
    static connect(device: VsockDevice, options?: {
        timeoutMs?: number;
    }): Promise<GuestSession>;
    /** Run one request/reply exchange on a pooled lane. `fn` must write one
     *  request and read its complete reply. Any exception from `fn` is a wire
     *  violation (semantic errors travel as errno in replies, not exceptions)
     *  and poisons the whole session. */
    exchange<T>(fn: (lane: Lane) => Promise<T>): Promise<T>;
    close(): void;
}
