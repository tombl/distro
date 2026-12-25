// SPDX-License-Identifier: MIT

import { FixedArray, Struct, U16BE, U8 } from "../bytes/index.ts";

export const EthernetType = { IPv4: 0x0800, ARP: 0x0806 } as const;

export const Mac = FixedArray(U8, 6);

export class EthernetHeader extends Struct({
  destination: Mac,
  source: Mac,
  type: U16BE,
}) {}
