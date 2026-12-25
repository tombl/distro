import { type Device } from "../machine/device.ts";
/** One evdev event: its type, code and value. */
export type EvdevEvent = readonly [type: number, code: number, value: number];
export interface InputDevice extends Device {
    /** Sends events that happened together, as one evdev report. */
    send(events: readonly EvdevEvent[]): void;
}
/** A keyboard, a mouse and a touchscreen, to attach to one machine. */
export interface InputDevices {
    keyboard: InputDevice;
    pointer: InputDevice;
    touch: InputDevice;
}
export declare function inputDevices(): InputDevices;
