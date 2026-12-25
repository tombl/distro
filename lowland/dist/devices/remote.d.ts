import { type Endpoint } from "../platform.ts";
import { type Device } from "../machine/device.ts";
/**
 * Creates an attachable virtio device whose driver and queue traversal live in
 * `endpoint`, normally a dedicated Worker serving a device with `serveDevice`.
 *
 * The endpoint may instead be a MessagePort. That form is useful when the
 * caller needs to initialize a worker with other data, or serve several
 * devices from one worker. Closing the device closes this protocol and its
 * driver; ownership of the Worker or MessagePort remains with the caller. The
 * caller must keep that endpoint alive until `device.closed` settles.
 *
 * @example
 * ```ts
 * const device = await workerDevice(new Worker("./disk-worker.js", { type: "module" }));
 * ```
 */
export declare function workerDevice(endpoint: Endpoint): Promise<Device>;
/**
 * Serves `device` over `endpoint` for `workerDevice` to attach to a machine.
 * In a dedicated worker, the usual endpoint is `self`; a MessagePort is useful
 * when the worker needs other initialization or serves more than one device.
 *
 * @example
 * ```ts
 * serveDevice(self, blockDevice(storage));
 * ```
 */
export declare function serveDevice(endpoint: Endpoint, handle: Device): void;
/**
 * Reports over `endpoint` that the device could not be set up, instead of
 * serving it: `workerDevice` rejects with an error carrying the same `name`
 * and `message`. An error left uncaught in a worker reaches the page without
 * either.
 *
 * @example
 * ```ts
 * try {
 *   // Throws NoModificationAllowedError (InvalidStateError in WebKit) while
 *   // another tab holds the file.
 *   const access = await file.createSyncAccessHandle();
 *   // `storage(access)` builds the application's BlockStorage over the handle.
 *   serveDevice(self, blockDevice(storage(access)));
 * } catch (error) {
 *   serveDeviceError(self, error);
 * }
 * ```
 */
export declare function serveDeviceError(endpoint: Endpoint, error: unknown): void;
