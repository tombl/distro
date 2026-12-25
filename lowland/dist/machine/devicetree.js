// SPDX-License-Identifier: MIT
import { Bytes, Struct, U32BE, U64BE, U8 } from "../bytes/index.js";
import { unreachable } from "../assert.js";
const FDT_MAGIC = 0xd00dfeed;
const FDT_BEGIN_NODE = 0x00000001;
const FDT_END_NODE = 0x00000002;
const FDT_PROP = 0x00000003;
const FDT_END = 0x00000009;
// https://devicetree-specification.readthedocs.io/en/latest/chapter5-flattened-format.html
const FdtHeader = Struct({
    magic: U32BE,
    totalsize: U32BE,
    off_dt_struct: U32BE,
    off_dt_strings: U32BE,
    off_mem_rsvmap: U32BE,
    version: U32BE,
    last_comp_version: U32BE,
    boot_cpuid_phys: U32BE,
    size_dt_strings: U32BE,
    size_dt_struct: U32BE,
});
const FdtReserveEntry = Struct({
    address: U64BE,
    size: U64BE,
});
const Property = Struct({
    len: U32BE,
    nameoff: U32BE,
});
function align(bytes, alignment) {
    const offset = bytes.length % alignment;
    if (offset !== 0) {
        for (let j = 0; j < alignment - offset; j++)
            bytes.alloc(U8);
    }
}
export function generate_devicetree(tree) {
    const bytes = new Bytes(1024);
    const strings = {};
    const header = bytes.alloc(FdtHeader);
    function walk_tree(node, name) {
        align(bytes, 4);
        bytes.alloc(U32BE).value = FDT_BEGIN_NODE;
        bytes.append(new TextEncoder().encode(name));
        bytes.alloc(U8).value = 0;
        align(bytes, 4);
        const children = Object.entries(node).filter(([, value]) => typeof value === "object" && value?.constructor === Object);
        const properties = Object.entries(node).filter(([, value]) => !(typeof value === "object" && value?.constructor === Object));
        for (const [name, prop] of properties) {
            align(bytes, 4);
            bytes.alloc(U32BE).value = FDT_PROP;
            const property = bytes.alloc(Property);
            (strings[name] ??= []).push(property);
            let value;
            switch (typeof prop) {
                case "number":
                    value = new Uint32Array(1).buffer;
                    new DataView(value).setUint32(0, prop);
                    break;
                case "bigint":
                    value = new BigUint64Array(1).buffer;
                    new DataView(value).setBigUint64(0, prop);
                    break;
                case "string":
                    value = new TextEncoder().encode(`${prop}\0`).buffer;
                    break;
                case "object":
                    if (prop instanceof Uint8Array) {
                        value = prop.buffer;
                    }
                    else {
                        value = new Uint32Array(prop.length).buffer;
                        const dv = new DataView(value);
                        for (const [i, n] of prop.entries()) {
                            dv.setUint32(i * 4, n);
                        }
                    }
                    break;
                case "undefined":
                    value = new Uint8Array().buffer;
                    break;
                default:
                    unreachable(prop, `unsupported prop type: ${typeof prop}`);
            }
            property.value.len = value.byteLength;
            bytes.append(new Uint8Array(value));
            align(bytes, 4);
        }
        for (const [name, child] of children)
            walk_tree(child, name);
        align(bytes, 4);
        bytes.alloc(U32BE).value = FDT_END_NODE;
    }
    Object.assign(header.value, {
        magic: FDT_MAGIC,
        version: 17,
        last_comp_version: 16,
        boot_cpuid_phys: 0,
    });
    align(bytes, 8);
    header.value.off_mem_rsvmap = bytes.length;
    bytes.alloc(FdtReserveEntry).value = { address: 0n, size: 0n };
    const begin_dt_struct = bytes.length;
    header.value.off_dt_struct = begin_dt_struct;
    walk_tree(tree, "");
    bytes.alloc(U32BE).value = FDT_END;
    header.value.size_dt_struct = bytes.length - begin_dt_struct;
    const begin_dt_strings = bytes.length;
    header.value.off_dt_strings = begin_dt_strings;
    for (const [str, refs] of Object.entries(strings)) {
        const offset = bytes.length;
        bytes.append(new TextEncoder().encode(str));
        bytes.alloc(U8).value = 0;
        for (const ref of refs)
            ref.value.nameoff = offset - begin_dt_strings;
    }
    header.value.size_dt_strings = bytes.length - begin_dt_strings;
    header.value.totalsize = bytes.length;
    return bytes.array;
}
