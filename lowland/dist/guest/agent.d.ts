import type { Machine } from "../machine/boot.ts";
import { type MachinePluginProvider } from "../machine/plugin.ts";
import { type Exec, type ExecOptions, type FileSystem, type Mount, type Unmount } from "./client.ts";
import type { CommandStatus } from "./process.ts";
/** The collected result of a guest command. Nonzero exit status does not reject `run()`. */
export interface RunResult {
    readonly status: CommandStatus;
    readonly stdout: Uint8Array;
    readonly stderr: Uint8Array;
}
/**
 * The Lowland guest-agent integration and the capabilities bound to its
 * private vsock connection. Pass this object to `bootMachine()` as a plugin,
 * then use its capabilities after `bootMachine()` resolves.
 */
export interface GuestAgent extends MachinePluginProvider {
    readonly fs: FileSystem;
    /** Starts a process with streaming standard I/O. */
    readonly exec: Exec;
    /** Runs a process and collects its status, stdout, and stderr. */
    run(argv: readonly string[], options?: ExecOptions): Promise<RunResult>;
    readonly mount: Mount;
    readonly unmount: Unmount;
}
/** Dependency hook for guest integrations whose booted work requires the agent. */
export declare function wait_for_agent(agent: GuestAgent, machine: Machine): Promise<void>;
/**
 * Creates a one-machine guest-agent integration. The plugin contributes the
 * GPT-wrapped agent EROFS, its vsock transport, and its boot arguments. The
 * partition label makes discovery independent of virtio device ordering. The
 * plugin does not finish booting until the agent is ready to accept requests.
 */
export declare function guestAgent(): GuestAgent;
