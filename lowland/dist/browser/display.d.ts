import type { DisplaySink } from "../devices/gpu.ts";
import type { InputDevices } from "../devices/input.ts";
/** Draws a GPU device's output on a canvas, resizing it to the guest's mode. */
export declare function canvasSink(canvas: HTMLCanvasElement | OffscreenCanvas): DisplaySink;
/**
 * Sends an element's browser events to `devices` until `signal` aborts. The
 * element is made focusable, and takes the keyboard when it is clicked.
 */
export declare function forwardInput(element: HTMLElement, devices: InputDevices, { signal }?: {
    signal?: AbortSignal;
}): void;
