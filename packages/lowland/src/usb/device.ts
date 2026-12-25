// SPDX-License-Identifier: MIT

/** The request part of a control transfer, as in WebUSB. */
export interface UsbControlSetup {
  requestType: "standard" | "class" | "vendor";
  recipient: "device" | "interface" | "endpoint" | "other";
  request: number;
  value: number;
  index: number;
}

export type UsbTransferStatus = "ok" | "stall" | "babble";

export interface UsbInResult {
  readonly status?: UsbTransferStatus;
  readonly data?: DataView;
}

export interface UsbOutResult {
  readonly status?: UsbTransferStatus;
  readonly bytesWritten: number;
}

export interface UsbConfiguration {
  readonly configurationValue: number;
  readonly interfaces: readonly {
    readonly interfaceNumber: number;
    readonly claimed: boolean;
    readonly alternates: readonly {
      readonly endpoints: readonly { readonly type: string; readonly packetSize: number }[];
    }[];
  }[];
}

/**
 * The part of WebUSB's `USBDevice` that a guest needs. A device granted by
 * `navigator.usb.requestDevice()` is one, and so is anything else that behaves
 * the same way, such as `serialUsbDevice()`.
 */
export interface UsbDevice {
  readonly usbVersionMajor: number;
  readonly opened: boolean;
  readonly configuration: UsbConfiguration | null;
  readonly configurations: readonly UsbConfiguration[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(value: number): Promise<void>;
  claimInterface(number: number): Promise<void>;
  selectAlternateInterface(number: number, alternate: number): Promise<void>;
  clearHalt(direction: "in" | "out", endpoint: number): Promise<void>;
  controlTransferIn(setup: UsbControlSetup, length: number): Promise<UsbInResult>;
  controlTransferOut(setup: UsbControlSetup, data?: Uint8Array<ArrayBuffer>): Promise<UsbOutResult>;
  transferIn(endpoint: number, length: number): Promise<UsbInResult>;
  transferOut(endpoint: number, data: Uint8Array<ArrayBuffer>): Promise<UsbOutResult>;
}
