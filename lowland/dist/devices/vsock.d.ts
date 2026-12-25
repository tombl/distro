import { type Device } from "../machine/device.ts";
/** A stream connection between this process and a guest, over vsock. */
export interface VsockConnection {
    /** Reads the next chunk; an empty chunk means the peer closed. */
    read(): Promise<Uint8Array>;
    /** Reads `length` bytes, or fewer if the peer closes first. */
    readExactly(length: number): Promise<Uint8Array>;
    /** Writes data, waiting for credit when the peer's buffer is full. */
    write(data: Uint8Array): Promise<void>;
    /** Closes the connection. */
    close(): void;
}
/** A listener for guest-initiated vsock connections on one port. */
export interface VsockListener {
    /** The port this listener is bound to. */
    readonly port: number;
    /** Unbinds the port; new connection attempts are reset. */
    close(): void;
    /** Resolves once the listener is closed and every handler has settled. */
    readonly finished: Promise<void>;
}
type VsockHandler = (connection: VsockConnection) => void | PromiseLike<void>;
/**
 * A virtio-vsock device: stream sockets between the guest and this process,
 * addressed by port.
 */
export interface VsockDevice extends Device {
    /** Connects to a vsock listener on `port` in the guest. */
    connect(port: number, options?: {
        /** Connection timeout in milliseconds. Defaults to 5000. */
        timeoutMs?: number;
    }): Promise<VsockConnection>;
    /**
     * Listens for guest connections to `port`, invoking `handler` once per
     * connection. The connection lives exactly as long as the handler: when
     * the returned promise resolves the connection is closed, and when it
     * rejects the connection is reset. Throws if `port` is already bound.
     * Device shutdown resets open connections and waits for running handlers.
     */
    listen(port: number, handler: VsockHandler): VsockListener;
}
/**
 * A virtio-vsock device. `guestCid` is the context ID assigned to the
 * guest, defaulting to 3.
 */
export declare function vsockDevice({ guestCid }?: {
    guestCid?: bigint;
}): VsockDevice;
export {};
