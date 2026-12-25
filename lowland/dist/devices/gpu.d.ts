import { type Device } from "../machine/device.ts";
/** Canvas RGBA pixels, in the shape of an `ImageData`, which Node lacks. */
export interface Picture {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8ClampedArray<ArrayBuffer>;
}
/** Shows a GPU device's output. Calls arrive in the order the guest made them. */
export interface DisplaySink {
    /**
     * Shows `dirty`, a part of `image`, which holds the whole framebuffer. The
     * image is reused for the next frame, so copy what must outlive the call.
     */
    present(image: Picture, dirty: {
        x: number;
        y: number;
        width: number;
        height: number;
    }): void;
    /** Shows nothing: the guest turned the display off. */
    blank?(): void;
    /** Replaces the pointer's image, or hides the pointer when it is `null`. */
    cursor?(image: Picture | null, hot_x: number, hot_y: number): void;
}
/** Guest memory that a renderer may write results to. */
export interface GuestBuffer {
    write(offset: number, data: Uint8Array): void;
}
/**
 * Draws for the guest's 3D contexts. A context can only name the resources
 * that the kernel attached to it. Methods throw a `RangeError` to refuse a
 * request, which the guest sees as an error response.
 */
export interface GpuRenderer {
    /** Tells guest programs which command stream this is. At most 63. */
    readonly capset: number;
    create_context(context_id: number): void;
    destroy_context(context_id: number): void;
    create_resource(resource_id: number, format: number, width: number, height: number): void;
    destroy_resource(resource_id: number): void;
    attach_resource(context_id: number, resource_id: number): void;
    detach_resource(context_id: number, resource_id: number): void;
    /**
     * Runs a command buffer. Its fence signals when this returns, or when the
     * promise it returns settles. `buffer` finds guest memory by resource.
     */
    submit(context_id: number, commands: readonly Uint8Array[], buffer: (resource_id: number) => GuestBuffer): void | Promise<void>;
    /** Shows a resource that `create_resource` made. */
    present(resource_id: number): void | Promise<void>;
    /** Forgets every context and resource. */
    reset(): void;
}
export interface GpuDeviceOptions {
    /** Adds 3D. It must share the display with `sink`, normally one canvas. */
    renderer?: GpuRenderer;
    /** The display's preferred size in pixels. The guest may pick another. */
    width: number;
    height: number;
    sink: DisplaySink;
}
export interface GpuDevice extends Device {
    /** Changes the preferred size, as if another monitor were plugged in. */
    resize(width: number, height: number): void;
}
/**
 * A virtio GPU with one display, visible in the guest as `/dev/dri/card0` and
 * `/dev/fb0`. Without a `renderer` the guest draws and `sink` shows.
 */
export declare function gpuDevice(options: GpuDeviceOptions): GpuDevice;
