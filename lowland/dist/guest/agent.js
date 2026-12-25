import { blockDevice } from "../devices/block.js";
import { vsockDevice } from "../devices/vsock.js";
import { machinePlugin, } from "../machine/plugin.js";
import { create_guest_client, } from "./client.js";
import { platform } from "../platform.js";
let agent_image;
function load_agent_image() {
    return (agent_image ??= platform.read(new URL("../../agent.img", import.meta.url)));
}
async function agent_device() {
    const bytes = await load_agent_image();
    return blockDevice({
        capacity: bytes.byteLength,
        read(offset, target) {
            const source = bytes.subarray(offset, offset + target.byteLength);
            target.set(source);
            return source.byteLength;
        },
    });
}
async function wait_for_guest(client, machine) {
    let machine_ended = false;
    const ended = machine.closed.then(() => {
        machine_ended = true;
        throw new Error("machine closed before guest agent became ready");
    }, (error) => {
        machine_ended = true;
        throw error;
    });
    const deadline = performance.now() + 30_000;
    let failure;
    do {
        try {
            await Promise.race([client.ping(1000), ended]);
            return;
        }
        catch (error) {
            if (machine_ended)
                throw error;
            failure = error;
        }
        await Promise.race([new Promise((resolve) => setTimeout(resolve, 25)), ended]);
    } while (performance.now() < deadline);
    throw new Error("guest agent did not become ready", { cause: failure });
}
async function collect(stream) {
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
const readiness = new WeakMap();
const machines_with_agent = new WeakSet();
/** Dependency hook for guest integrations whose booted work requires the agent. */
export function wait_for_agent(agent, machine) {
    const wait = readiness.get(agent);
    if (!wait)
        throw new TypeError("guest agent was not created by guestAgent()");
    return wait(machine);
}
/**
 * Creates a one-machine guest-agent integration. The plugin contributes the
 * GPT-wrapped agent EROFS, its vsock transport, and its boot arguments. The
 * partition label makes discovery independent of virtio device ordering. The
 * plugin does not finish booting until the agent is ready to accept requests.
 */
export function guestAgent() {
    const vsock = vsockDevice();
    const client = create_guest_client(vsock);
    let configured = false;
    let attached_machine;
    let ready;
    const wait = (machine) => {
        if (!configured)
            return Promise.reject(new Error("guest agent is not attached to this machine"));
        if (attached_machine && attached_machine !== machine) {
            return Promise.reject(new Error("guest agent is attached to a different machine"));
        }
        attached_machine = machine;
        return (ready ??= wait_for_guest(client, machine));
    };
    const plugin = {
        async configure(setup) {
            if (configured)
                throw new Error("guest agent is already attached to a machine");
            if (machines_with_agent.has(setup)) {
                throw new Error("a machine supports one guest agent");
            }
            configured = true;
            machines_with_agent.add(setup);
            // Register the vsock before loading the packaged asset so configuration
            // cleanup owns it even when loading the EROFS fails.
            setup.devices.add(vsock);
            setup.devices.add(await agent_device());
            setup.args.add("root=PARTLABEL=LOWLAND_AGENT", "rootfstype=erofs", "ro", "rootwait", "init=/init");
        },
        async booted(machine) {
            await wait(machine);
        },
    };
    const agent = {
        fs: client.fs,
        exec: client.exec,
        mount: client.mount,
        unmount: client.unmount,
        async run(argv, options) {
            const child = await client.exec(argv, options);
            const [status, stdout, stderr] = await Promise.all([
                child.status,
                collect(child.stdout),
                collect(child.stderr),
                child.stdin.close(),
            ]);
            return { status, stdout, stderr };
        },
        [machinePlugin]() {
            return plugin;
        },
    };
    readiness.set(agent, wait);
    return agent;
}
