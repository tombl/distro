import { type MachineTerminationReason, type UserContext } from "./wasm.ts";
/** A compiled user image whose memory is not allocated yet. */
interface ExecImage {
    module: WebAssembly.Module;
    minimum_pages: number;
    maximum_pages: number;
}
export interface ExecSuccessor extends ExecImage {
    control: Int32Array<SharedArrayBuffer>;
}
export interface InitMessage {
    type: "init";
    fn: number;
    arg: number;
    vmlinux: WebAssembly.Module;
    memory: WebAssembly.Memory;
    user: UserContext | null;
    /** Set for a COPY clone. */
    copy: boolean;
    /**
     * The kernel's struct wasm_spawn_wait for a COPY clone or an exec
     * successor: this worker stores the result in it and raises its irq.
     */
    spawn_wait: number | null;
    /** Set when this worker succeeds an execing worker. */
    exec: ExecSuccessor | null;
}
export interface ForwardedInitMessage {
    type: "forwarded_init";
    port: MessagePort;
}
export type WorkerMessage = {
    type: "spawn_worker";
    name: string;
    port: MessagePort;
} | {
    type: "boot_console_write";
    message: ArrayBuffer;
} | {
    type: "boot_console_close";
} | {
    type: "terminate_machine";
    reason: MachineTerminationReason;
} | {
    type: "run_on_main";
    fn: number;
    arg: number;
} | {
    type: "trigger_irq";
    irq: number;
} | {
    type: "worker_exit";
};
export {};
