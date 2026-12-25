interface EventEndpoint {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
    addEventListener(type: "messageerror", listener: (event: MessageEvent) => void): void;
    addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
    removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
    removeEventListener(type: "messageerror", listener: (event: MessageEvent) => void): void;
    removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
    start?(): void;
}
interface EmitterEndpoint {
    postMessage(message: unknown, transfer?: any[]): void;
    on(type: "message", listener: (message: unknown) => void): void;
    on(type: "messageerror" | "error", listener: (error: Error) => void): void;
    off(type: "message", listener: (message: unknown) => void): void;
    off(type: "messageerror" | "error", listener: (error: Error) => void): void;
    start?(): void;
}
/** A browser Worker, MessagePort, or Node worker used for bidirectional messages. */
export type Endpoint = EventEndpoint | EmitterEndpoint;
export type WorkerEndpoint = Endpoint & {
    terminate(): void | Promise<unknown>;
};
export interface EndpointHandlers {
    message(message: unknown): void;
    error?(error: Error): void;
}
interface Platform {
    read(url: URL): Promise<Uint8Array<ArrayBuffer>>;
    read_wasm(url: URL): Promise<{
        bytes: Uint8Array<ArrayBuffer>;
        module: WebAssembly.Module;
    }>;
    /** Starts machine/worker.ts. */
    spawn_worker(name: string): WorkerEndpoint;
    /** In a worker, the endpoint to the thread that started it. */
    readonly parent: Endpoint | null;
    /** Ends this worker. Messages posted after this may not arrive. */
    exit(): void;
    /** Returns a function that stops listening. */
    listen(endpoint: Endpoint, handlers: EndpointHandlers): () => void;
}
export declare const platform: Platform;
export {};
