export declare const EV_SYN = 0;
export declare const EV_KEY = 1;
export declare const EV_REL = 2;
export declare const EV_ABS = 3;
export declare const EV_REP = 20;
export declare const INPUT_PROP_DIRECT = 1;
export declare const REL_HWHEEL = 6;
export declare const REL_WHEEL = 8;
export declare const REL_WHEEL_HI_RES = 11;
export declare const REL_HWHEEL_HI_RES = 12;
export declare const ABS_X = 0;
export declare const ABS_Y = 1;
export declare const ABS_MT_SLOT = 47;
export declare const ABS_MT_POSITION_X = 53;
export declare const ABS_MT_POSITION_Y = 54;
export declare const ABS_MT_TRACKING_ID = 57;
export declare const BTN_LEFT = 272;
export declare const BTN_TOUCH = 330;
/** The range of absolute coordinates, whatever the display's size. */
export declare const ABS_MAX = 32767;
export declare const TOUCH_SLOTS = 10;
/** Linux key codes by `KeyboardEvent.code`, which also names a key by position. */
export declare const keys: Record<string, number>;
/** `MouseEvent.button` to evdev: left, middle, right, back and forward. */
export declare const buttons: number[];
