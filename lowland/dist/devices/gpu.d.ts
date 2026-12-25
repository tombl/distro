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
export interface GpuDeviceOptions {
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
 * `/dev/fb0`. It has no 3D acceleration: the guest draws, `sink` shows.
 */
export declare function gpuDevice(options: GpuDeviceOptions): GpuDevice;
