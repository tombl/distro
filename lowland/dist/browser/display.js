// SPDX-License-Identifier: MIT
/// <reference lib="dom" />
import { assert } from "../assert.js";
import { ABS_MAX, ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_SLOT, ABS_MT_TRACKING_ID, ABS_X, ABS_Y, BTN_TOUCH, EV_ABS, EV_KEY, EV_REL, REL_HWHEEL, REL_HWHEEL_HI_RES, REL_WHEEL, REL_WHEEL_HI_RES, TOUCH_SLOTS, buttons, keys, } from "../devices/input_codes.js";
/** Draws a GPU device's output on a canvas, resizing it to the guest's mode. */
export function canvasSink(canvas) {
    const context = canvas.getContext("2d", { alpha: false });
    assert(context, "the canvas already has another kind of context");
    return {
        present(picture, { x, y, width, height }) {
            const image = new ImageData(picture.data, picture.width);
            if (canvas.width !== image.width || canvas.height !== image.height) {
                canvas.width = image.width;
                canvas.height = image.height;
                context.putImageData(image, 0, 0);
                return;
            }
            context.putImageData(image, 0, 0, x, y, width, height);
        },
        blank() {
            context.clearRect(0, 0, canvas.width, canvas.height);
        },
        cursor(image, hot_x, hot_y) {
            // Only an element has a pointer over it; a worker's canvas does not.
            if (!("style" in canvas))
                return;
            if (!image) {
                canvas.style.cursor = "none";
                return;
            }
            const picture = document.createElement("canvas");
            picture.width = image.width;
            picture.height = image.height;
            picture.getContext("2d").putImageData(new ImageData(image.data, image.width), 0, 0);
            canvas.style.cursor = `url(${picture.toDataURL()}) ${hot_x} ${hot_y}, default`;
        },
    };
}
const PIXELS_PER_NOTCH = 100;
const LINES_PER_NOTCH = 3;
/**
 * Sends an element's browser events to `devices` until `signal` aborts. The
 * element is made focusable, and takes the keyboard when it is clicked.
 */
export function forwardInput(element, devices, { signal } = {}) {
    const { keyboard, pointer, touch } = devices;
    const down = new Set();
    const slots = new Map();
    let tracking_id = 0;
    // evdev wheel events are whole notches, with 120ths beside them.
    const wheel = { x: 0, y: 0 };
    if (element.tabIndex < 0)
        element.tabIndex = 0;
    element.style.touchAction = "none";
    const position = ({ clientX, clientY }) => {
        const box = element.getBoundingClientRect();
        const scale = (value, size) => Math.round(Math.min(Math.max(value / size, 0), 1) * ABS_MAX);
        return [scale(clientX - box.left, box.width), scale(clientY - box.top, box.height)];
    };
    const key = (event) => {
        const code = keys[event.code];
        if (code === undefined)
            return;
        event.preventDefault();
        // The guest repeats held keys itself.
        if (event.repeat)
            return;
        if (event.type === "keydown")
            down.add(code);
        else
            down.delete(code);
        keyboard.send([[EV_KEY, code, event.type === "keydown" ? 1 : 0]]);
    };
    const release_keys = () => {
        keyboard.send([...down].map((code) => [EV_KEY, code, 0]));
        down.clear();
    };
    const point = (event) => {
        const [x, y] = position(event);
        if (event.pointerType === "touch") {
            touch_point(event, x, y);
            return;
        }
        const events = [
            [EV_ABS, ABS_X, x],
            [EV_ABS, ABS_Y, y],
        ];
        // Buttons pressed while another is held arrive as moves, not as downs.
        const button = buttons[event.button];
        if (button !== undefined) {
            const mask = [1, 4, 2, 8, 16][event.button];
            const pressed = (event.buttons & mask) !== 0;
            events.push([EV_KEY, button, pressed ? 1 : 0]);
            if (pressed) {
                element.focus();
                element.setPointerCapture(event.pointerId);
            }
            event.preventDefault();
        }
        pointer.send(events);
    };
    const touch_point = (event, x, y) => {
        const { type, pointerId } = event;
        event.preventDefault();
        let slot = slots.get(pointerId);
        const events = [];
        if (type === "pointerdown") {
            element.focus();
            const used = new Set(slots.values());
            slot = Array.from({ length: TOUCH_SLOTS }, (_, i) => i).find((i) => !used.has(i));
            if (slot === undefined)
                return;
            slots.set(pointerId, slot);
            tracking_id = (tracking_id + 1) & 0xffff;
            events.push([EV_ABS, ABS_MT_SLOT, slot], [EV_ABS, ABS_MT_TRACKING_ID, tracking_id]);
            if (slots.size === 1)
                events.push([EV_KEY, BTN_TOUCH, 1]);
        }
        else {
            if (slot === undefined)
                return;
            events.push([EV_ABS, ABS_MT_SLOT, slot]);
        }
        if (type === "pointerup" || type === "pointercancel") {
            slots.delete(pointerId);
            events.push([EV_ABS, ABS_MT_TRACKING_ID, -1]);
            if (slots.size === 0)
                events.push([EV_KEY, BTN_TOUCH, 0]);
        }
        else {
            events.push([EV_ABS, ABS_MT_POSITION_X, x], [EV_ABS, ABS_MT_POSITION_Y, y]);
            if (slot === 0)
                events.push([EV_ABS, ABS_X, x], [EV_ABS, ABS_Y, y]);
        }
        touch.send(events);
    };
    const scroll = (event) => {
        event.preventDefault();
        const notch = [PIXELS_PER_NOTCH, LINES_PER_NOTCH, 1][event.deltaMode];
        const events = [];
        const axis = (name, delta, code, hi_res) => {
            const amount = Math.round((delta / notch) * 120);
            if (amount === 0)
                return;
            events.push([EV_REL, hi_res, amount]);
            wheel[name] += amount;
            const notches = Math.trunc(wheel[name] / 120);
            if (notches === 0)
                return;
            wheel[name] -= notches * 120;
            events.push([EV_REL, code, notches]);
        };
        // evdev counts scrolling up as positive, and the browser as negative.
        axis("y", -event.deltaY, REL_WHEEL, REL_WHEEL_HI_RES);
        axis("x", event.deltaX, REL_HWHEEL, REL_HWHEEL_HI_RES);
        pointer.send(events);
    };
    const options = { signal };
    element.addEventListener("keydown", key, options);
    element.addEventListener("keyup", key, options);
    element.addEventListener("blur", release_keys, options);
    element.addEventListener("pointerdown", point, options);
    element.addEventListener("pointermove", point, options);
    element.addEventListener("pointerup", point, options);
    element.addEventListener("pointercancel", point, options);
    element.addEventListener("wheel", scroll, { ...options, passive: false });
    element.addEventListener("contextmenu", (event) => event.preventDefault(), options);
}
