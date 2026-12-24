// SPDX-License-Identifier: MIT
/** The Internet checksum (RFC 1071) over the concatenation of `parts`. */
export function checksum(...parts) {
    let sum = 0;
    let high;
    for (const part of parts) {
        for (const byte of part) {
            if (high === undefined)
                high = byte;
            else {
                sum += (high << 8) | byte;
                high = undefined;
            }
        }
    }
    if (high !== undefined)
        sum += high << 8;
    while (sum >>> 16)
        sum = (sum & 0xffff) + (sum >>> 16);
    return ~sum & 0xffff;
}
