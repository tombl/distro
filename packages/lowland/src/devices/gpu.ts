// SPDX-License-Identifier: MIT

import { FixedArray, Reader, Struct, U32LE, U64LE, U8 } from "../bytes/index.ts";
import { assert } from "../assert.ts";
import { type Device, public_handle } from "../machine/device.ts";
import { VirtioDevice, type VirtioConnectionContext } from "../virtio/device.ts";
import type { Virtqueue, VirtqueueChain } from "../virtio/queue.ts";

const Features = {
  VIRGL: 1n << 0n,
  RESOURCE_BLOB: 1n << 3n,
  CONTEXT_INIT: 1n << 4n,
} as const;

const EVENT_DISPLAY = 1 << 0;
const FLAG_FENCE = 1 << 0;
const FLAG_RING_IDX = 1 << 1;
const MAX_SCANOUTS = 16;
/** The cursor plane's fixed size, in pixels. */
const CURSOR_SIZE = 64;

const Command = {
  GET_DISPLAY_INFO: 0x0100,
  RESOURCE_CREATE_2D: 0x0101,
  RESOURCE_UNREF: 0x0102,
  SET_SCANOUT: 0x0103,
  RESOURCE_FLUSH: 0x0104,
  TRANSFER_TO_HOST_2D: 0x0105,
  RESOURCE_ATTACH_BACKING: 0x0106,
  RESOURCE_DETACH_BACKING: 0x0107,
  GET_CAPSET_INFO: 0x0108,
  GET_CAPSET: 0x0109,
  RESOURCE_CREATE_BLOB: 0x010c,
  SET_SCANOUT_BLOB: 0x010d,
  CTX_CREATE: 0x0200,
  CTX_DESTROY: 0x0201,
  CTX_ATTACH_RESOURCE: 0x0202,
  CTX_DETACH_RESOURCE: 0x0203,
  RESOURCE_CREATE_3D: 0x0204,
  TRANSFER_TO_HOST_3D: 0x0205,
  TRANSFER_FROM_HOST_3D: 0x0206,
  SUBMIT_3D: 0x0207,
  UPDATE_CURSOR: 0x0300,
  MOVE_CURSOR: 0x0301,
} as const;

const Response = {
  OK_NODATA: 0x1100,
  OK_DISPLAY_INFO: 0x1101,
  OK_CAPSET_INFO: 0x1102,
  OK_CAPSET: 0x1103,
  ERR_UNSPEC: 0x1200,
  ERR_INVALID_SCANOUT_ID: 0x1202,
  ERR_INVALID_RESOURCE_ID: 0x1203,
  ERR_INVALID_CONTEXT_ID: 0x1204,
  ERR_INVALID_PARAMETER: 0x1205,
} as const;

class GpuConfig extends Struct({
  events_read: U32LE,
  events_clear: U32LE,
  num_scanouts: U32LE,
  num_capsets: U32LE,
}) {}

class Header extends Struct({
  type: U32LE,
  flags: U32LE,
  fence_id: U64LE,
  ctx_id: U32LE,
  ring_idx: U8,
  padding: FixedArray(U8, 3),
}) {}

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
class RectStruct extends Struct({ x: U32LE, y: U32LE, width: U32LE, height: U32LE }) {}

class DisplayMode extends Struct({ rect: RectStruct, enabled: U32LE, flags: U32LE }) {}
class CreateResource extends Struct({
  resource_id: U32LE,
  format: U32LE,
  width: U32LE,
  height: U32LE,
}) {}
class ResourceId extends Struct({ resource_id: U32LE, padding: U32LE }) {}
class SetScanout extends Struct({ rect: RectStruct, scanout_id: U32LE, resource_id: U32LE }) {}
class Flush extends Struct({ rect: RectStruct, resource_id: U32LE, padding: U32LE }) {}
class Transfer extends Struct({
  rect: RectStruct,
  offset: U64LE,
  resource_id: U32LE,
  padding: U32LE,
}) {}
class AttachBacking extends Struct({ resource_id: U32LE, nr_entries: U32LE }) {}
class MemoryEntry extends Struct({ addr: U64LE, length: U32LE, padding: U32LE }) {}
class CreateBlob extends Struct({
  resource_id: U32LE,
  blob_mem: U32LE,
  blob_flags: U32LE,
  nr_entries: U32LE,
  blob_id: U64LE,
  size: U64LE,
}) {}
class SetScanoutBlob extends Struct({
  rect: RectStruct,
  scanout_id: U32LE,
  resource_id: U32LE,
  width: U32LE,
  height: U32LE,
  format: U32LE,
  padding: U32LE,
  strides: FixedArray(U32LE, 4),
  offsets: FixedArray(U32LE, 4),
}) {}
class CapsetInfo extends Struct({
  capset_id: U32LE,
  max_version: U32LE,
  max_size: U32LE,
  padding: U32LE,
}) {}
class CreateResource3D extends Struct({
  resource_id: U32LE,
  target: U32LE,
  format: U32LE,
  bind: U32LE,
  width: U32LE,
  height: U32LE,
  depth: U32LE,
  array_size: U32LE,
  last_level: U32LE,
  nr_samples: U32LE,
  flags: U32LE,
  padding: U32LE,
}) {}
class Submit extends Struct({ size: U32LE, padding: U32LE }) {}
class Cursor extends Struct({
  scanout_id: U32LE,
  x: U32LE,
  y: U32LE,
  pos_padding: U32LE,
  resource_id: U32LE,
  hot_x: U32LE,
  hot_y: U32LE,
  padding: U32LE,
}) {}

/** A response's type, and how many bytes follow its header. */
interface Reply {
  type: number;
  written?: number;
}

function refusal(error: unknown): Reply {
  if (!(error instanceof RangeError)) throw error;
  return { type: Response.ERR_INVALID_PARAMETER };
}

/** How a virtio format's 32-bit little-endian pixels map to canvas RGBA. */
const formats: Record<number, { swap: boolean; opaque: boolean }> = {
  1: { swap: true, opaque: false }, // B8G8R8A8
  2: { swap: true, opaque: true }, // B8G8R8X8
  67: { swap: false, opaque: false }, // R8G8B8A8
  134: { swap: false, opaque: true }, // R8G8B8X8
};

/** Canvas RGBA pixels, in the shape of an `ImageData`, which Node lacks. */
export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray<ArrayBuffer>;
}

const create_picture = (width: number, height: number): Picture => ({
  width,
  height,
  data: new Uint8ClampedArray(width * height * 4),
});

/** The guest pages behind a resource, as one byte range. */
class Backing implements GuestBuffer {
  #memory: WebAssembly.Memory;
  #segments: { offset: number; address: number; length: number }[] = [];

  constructor(memory: WebAssembly.Memory, entries: Iterable<{ addr: bigint; length: number }>) {
    this.#memory = memory;
    let offset = 0;
    for (const { addr, length } of entries) {
      const address = Number(addr);
      const last = this.#segments.at(-1);
      if (last && last.address + last.length === address) last.length += length;
      else this.#segments.push({ offset, address, length });
      offset += length;
    }
  }

  /** The views of guest memory that make up `length` bytes from `offset`. */
  *views(offset: number, length: number): Generator<Uint8Array> {
    const end = offset + length;
    for (const segment of this.#segments) {
      const from = Math.max(offset, segment.offset);
      const to = Math.min(end, segment.offset + segment.length);
      if (from >= to) continue;
      yield new Uint8Array(this.#memory.buffer, segment.address + from - segment.offset, to - from);
      offset = to;
    }
    if (offset < end) throw new RangeError("access past the end of a GPU resource");
  }

  write(offset: number, data: Uint8Array) {
    let at = 0;
    for (const view of this.views(offset, data.byteLength)) {
      view.set(data.subarray(at, at + view.byteLength));
      at += view.byteLength;
    }
  }
}

/** Where a framebuffer's pixels are within its backing. */
interface Layout {
  format: number;
  width: number;
  height: number;
  stride: number;
  offset: number;
}

interface Resource {
  /** Set when the renderer holds the contents. */
  rendered?: boolean;
  /** Contexts it is attached to. */
  contexts?: Set<number>;
  backing?: Backing;
  /** Set for 2D resources. A blob gets its layout when it is scanned out. */
  layout?: Layout;
  /** What the display shows, as canvas RGBA. Filled by transfers and flushes. */
  image?: Picture;
  blob: boolean;
}

interface Scanout {
  resource_id: number;
  rect: Rect;
}

const intersect = (a: Rect, width: number, height: number): Rect => {
  const x = Math.min(a.x, width);
  const y = Math.min(a.y, height);
  return {
    x,
    y,
    width: Math.min(a.width, width - x),
    height: Math.min(a.height, height - y),
  };
};

/** Copies `rect` out of guest memory, converting it to canvas RGBA. */
function copy_pixels(backing: Backing, layout: Layout, rect: Rect, image: Picture) {
  const format = formats[layout.format];
  if (!format) throw new RangeError(`unsupported GPU format ${layout.format}`);
  const target = new Uint32Array(image.data.buffer);
  const alpha = format.opaque ? 0xff000000 : 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    let to = y * image.width + rect.x;
    const start = layout.offset + y * layout.stride + rect.x * 4;
    for (const bytes of backing.views(start, rect.width * 4)) {
      const source = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
      if (format.swap) {
        for (let i = 0; i < source.length; i++) {
          const pixel = source[i]!;
          target[to++] =
            (pixel & 0xff00ff00) | alpha | ((pixel >>> 16) & 0xff) | ((pixel & 0xff) << 16);
        }
      } else {
        for (let i = 0; i < source.length; i++) target[to++] = source[i]! | alpha;
      }
    }
  }
}

/** Shows a GPU device's output. Calls arrive in the order the guest made them. */
export interface DisplaySink {
  /**
   * Shows `dirty`, a part of `image`, which holds the whole framebuffer. The
   * image is reused for the next frame, so copy what must outlive the call.
   */
  present(image: Picture, dirty: { x: number; y: number; width: number; height: number }): void;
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
  submit(
    context_id: number,
    commands: readonly Uint8Array[],
    buffer: (resource_id: number) => GuestBuffer,
  ): void | Promise<void>;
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

class VirtioGpu extends VirtioDevice {
  readonly #sink: DisplaySink;
  readonly #renderer: GpuRenderer | undefined;
  readonly #contexts = new Set<number>();
  readonly #gpu_config: GpuConfig;
  readonly #resources = new Map<number, Resource>();
  #memory: WebAssembly.Memory | undefined;
  #size: { width: number; height: number };
  #scanout: Scanout | undefined;

  constructor({ width, height, sink, renderer }: GpuDeviceOptions) {
    const config = new Uint8Array(GpuConfig.size);
    let features = Features.RESOURCE_BLOB as bigint;
    if (renderer) features |= Features.VIRGL | Features.CONTEXT_INIT;
    super({ id: 16, queues: 2, features, config });
    this.#renderer = renderer;
    this.#gpu_config = new GpuConfig(config);
    this.#gpu_config.num_scanouts = 1;
    this.#gpu_config.num_capsets = renderer ? 1 : 0;
    this.#size = { width, height };
    this.#sink = sink;
  }

  override attach(context: VirtioConnectionContext) {
    this.#memory = context.memory;
    return super.attach(context);
  }

  resize(width: number, height: number) {
    if (this.#size.width === width && this.#size.height === height) return;
    this.#size = { width, height };
    this.#gpu_config.events_read = EVENT_DISPLAY;
    this.update_config();
  }

  protected kick(_vq: number, queue: Virtqueue) {
    for (const chain of queue) this.#request(chain);
  }

  protected override reset() {
    this.#resources.clear();
    this.#contexts.clear();
    this.#renderer?.reset();
    this.#scanout = undefined;
    this.#sink.blank?.();
  }

  #request(chain: VirtqueueChain) {
    const buffers = [...chain];
    const inputs = buffers.filter(({ writable }) => !writable).map(({ array }) => array);
    const header = new Reader(inputs[0]!).struct(Header);
    const output = buffers.find(({ writable }) => writable)?.array;

    let result: Reply | Promise<Reply>;
    try {
      result = this.#dispatch(header, inputs, output);
    } catch (error) {
      result = refusal(error);
    }
    const respond = ({ type, written = 0 }: Reply) => {
      // Cursor commands have no response.
      if (!output) {
        chain.release(0);
        return;
      }
      const response = new Header(output);
      response.type = type;
      // The command is done, so the response also signals its fence.
      response.flags = header.flags & (FLAG_FENCE | FLAG_RING_IDX);
      response.fence_id = header.fence_id;
      response.ctx_id = header.ctx_id;
      response.ring_idx = header.ring_idx;
      chain.release(Header.size + written);
    };
    if (result instanceof Promise) this.spawn(result.catch(refusal).then(respond));
    else respond(result);
  }

  #dispatch(
    header: Header,
    inputs: Uint8Array[],
    output: Uint8Array | undefined,
  ): Reply | Promise<Reply> {
    if (header.type === Command.SUBMIT_3D) return this.#submit(header.ctx_id, inputs);
    // The driver sends a command and its trailing data as separate buffers.
    const input = new Uint8Array(inputs.reduce((total, { length }) => total + length, 0));
    let length = 0;
    for (const array of inputs) {
      input.set(array, length);
      length += array.length;
    }
    const reader = new Reader(input);
    reader.struct(Header);
    const body = output?.subarray(Header.size);
    switch (header.type) {
      case Command.GET_DISPLAY_INFO:
        assert(body, "display info needs a response buffer");
        this.#display_info(body);
        return { type: Response.OK_DISPLAY_INFO, written: DisplayMode.size * MAX_SCANOUTS };
      case Command.GET_CAPSET_INFO: {
        assert(body, "capset info needs a response buffer");
        if (!this.#renderer) return { type: Response.ERR_UNSPEC };
        const info = new CapsetInfo(body);
        info.capset_id = this.#renderer.capset;
        info.max_version = 1;
        info.max_size = 4;
        return { type: Response.OK_CAPSET_INFO, written: CapsetInfo.size };
      }
      case Command.GET_CAPSET:
        // Its contents are only a version, zero so far.
        assert(body, "a capset needs a response buffer");
        body.fill(0, 0, 4);
        return { type: Response.OK_CAPSET, written: 4 };
      case Command.RESOURCE_FLUSH: {
        const { rect, resource_id } = reader.struct(Flush);
        const done = this.#flush(resource_id, rect);
        return done instanceof Promise ? done.then((type) => ({ type })) : { type: done };
      }
      default:
        return { type: this.#command(header.type, header.ctx_id, reader) };
    }
  }

  #submit(context_id: number, [command, ...data]: Uint8Array[]): Reply | Promise<Reply> {
    if (!this.#renderer || !this.#contexts.has(context_id)) {
      return { type: Response.ERR_INVALID_CONTEXT_ID };
    }
    // The commands follow the request, normally in buffers of their own.
    const rest = command!.subarray(Header.size + Submit.size);
    if (rest.length) data.unshift(rest);
    const done = this.#renderer.submit(context_id, data, (resource_id) => {
      const { backing, contexts } = this.#resources.get(resource_id) ?? {};
      if (!backing || !contexts?.has(context_id)) {
        throw new RangeError(`resource ${resource_id} is not a buffer of this context`);
      }
      return backing;
    });
    return done ? done.then(() => ({ type: Response.OK_NODATA })) : { type: Response.OK_NODATA };
  }

  #flush(resource_id: number, rect: Rect): number | Promise<number> {
    const { backing, layout, image, blob, rendered } = this.#resources.get(resource_id) ?? {};
    const shown = this.#scanout?.resource_id === resource_id;
    if (rendered) {
      const done = shown ? this.#renderer!.present(resource_id) : undefined;
      return done ? done.then(() => Response.OK_NODATA) : Response.OK_NODATA;
    }
    if (!layout || !image) return Response.ERR_INVALID_RESOURCE_ID;
    const dirty = intersect(rect, layout.width, layout.height);
    if (blob) {
      if (!backing) return Response.ERR_UNSPEC;
      copy_pixels(backing, layout, dirty, image);
    }
    if (shown) this.#sink.present(image, dirty);
    return Response.OK_NODATA;
  }

  #display_info(output: Uint8Array) {
    const mode = new DisplayMode(output);
    mode.rect.width = this.#size.width;
    mode.rect.height = this.#size.height;
    mode.enabled = 1;
    this.#gpu_config.events_read = 0;
  }

  #command(type: number, context_id: number, reader: Reader): number {
    switch (type) {
      case Command.RESOURCE_CREATE_2D: {
        const { resource_id, format, width, height } = reader.struct(CreateResource);
        if (!resource_id || this.#resources.has(resource_id)) {
          return Response.ERR_INVALID_RESOURCE_ID;
        }
        if (!formats[format] || !width || !height) return Response.ERR_INVALID_PARAMETER;
        const layout = { format, width, height, stride: width * 4, offset: 0 };
        this.#resources.set(resource_id, {
          layout,
          image: create_picture(width, height),
          blob: false,
        });
        return Response.OK_NODATA;
      }
      case Command.RESOURCE_CREATE_BLOB: {
        const { resource_id, nr_entries } = reader.struct(CreateBlob);
        if (!resource_id || this.#resources.has(resource_id)) {
          return Response.ERR_INVALID_RESOURCE_ID;
        }
        this.#resources.set(resource_id, {
          backing: this.#backing(reader, nr_entries),
          blob: true,
        });
        return Response.OK_NODATA;
      }
      case Command.RESOURCE_UNREF: {
        const { resource_id } = reader.struct(ResourceId);
        const resource = this.#resources.get(resource_id);
        if (!this.#resources.delete(resource_id)) return Response.ERR_INVALID_RESOURCE_ID;
        if (resource?.rendered) this.#renderer!.destroy_resource(resource_id);
        if (this.#scanout?.resource_id === resource_id) this.#blank();
        return Response.OK_NODATA;
      }
      case Command.RESOURCE_ATTACH_BACKING: {
        const { resource_id, nr_entries } = reader.struct(AttachBacking);
        const resource = this.#resources.get(resource_id);
        if (!resource) return Response.ERR_INVALID_RESOURCE_ID;
        resource.backing = this.#backing(reader, nr_entries);
        return Response.OK_NODATA;
      }
      case Command.RESOURCE_DETACH_BACKING: {
        const resource = this.#resources.get(reader.struct(ResourceId).resource_id);
        if (!resource) return Response.ERR_INVALID_RESOURCE_ID;
        resource.backing = undefined;
        return Response.OK_NODATA;
      }
      case Command.TRANSFER_TO_HOST_2D: {
        const { rect, offset, resource_id } = reader.struct(Transfer);
        const resource = this.#resources.get(resource_id);
        if (!resource) return Response.ERR_INVALID_RESOURCE_ID;
        // The driver also sends these for its own blobs, which need none.
        if (resource.blob) return Response.OK_NODATA;
        const { backing, layout, image } = resource;
        if (!backing || !layout || !image) return Response.ERR_UNSPEC;
        const { x, y, width, height } = intersect(rect, layout.width, layout.height);
        // `offset` is that of the rectangle's first pixel.
        const origin = Number(offset) - y * layout.stride - x * 4;
        copy_pixels(backing, { ...layout, offset: origin }, { x, y, width, height }, image);
        return Response.OK_NODATA;
      }
      case Command.SET_SCANOUT: {
        const { rect, scanout_id, resource_id } = reader.struct(SetScanout);
        return this.#set_scanout(scanout_id, resource_id, rect);
      }
      case Command.SET_SCANOUT_BLOB: {
        const { rect, scanout_id, resource_id, width, height, format, strides, offsets } =
          reader.struct(SetScanoutBlob);
        const resource = this.#resources.get(resource_id);
        if (resource) {
          if (!formats[format] || !width || !height) return Response.ERR_INVALID_PARAMETER;
          resource.layout = { format, width, height, stride: strides[0]!, offset: offsets[0]! };
          if (resource.image?.width !== width || resource.image.height !== height) {
            resource.image = create_picture(width, height);
          }
        }
        return this.#set_scanout(scanout_id, resource_id, rect);
      }
      case Command.CTX_CREATE:
        if (!this.#renderer || this.#contexts.has(context_id)) {
          return Response.ERR_INVALID_CONTEXT_ID;
        }
        this.#renderer.create_context(context_id);
        this.#contexts.add(context_id);
        return Response.OK_NODATA;
      case Command.CTX_DESTROY:
        if (!this.#contexts.delete(context_id)) return Response.ERR_INVALID_CONTEXT_ID;
        for (const { contexts } of this.#resources.values()) contexts?.delete(context_id);
        this.#renderer!.destroy_context(context_id);
        return Response.OK_NODATA;
      case Command.CTX_ATTACH_RESOURCE:
      case Command.CTX_DETACH_RESOURCE: {
        const { resource_id } = reader.struct(ResourceId);
        const resource = this.#resources.get(resource_id);
        if (!resource) return Response.ERR_INVALID_RESOURCE_ID;
        const attach = type === Command.CTX_ATTACH_RESOURCE;
        resource.contexts ??= new Set();
        if (attach) resource.contexts.add(context_id);
        else resource.contexts.delete(context_id);
        // The driver detaches files that never made a context.
        if (resource.rendered && this.#contexts.has(context_id)) {
          if (attach) this.#renderer!.attach_resource(context_id, resource_id);
          else this.#renderer!.detach_resource(context_id, resource_id);
        }
        return Response.OK_NODATA;
      }
      case Command.RESOURCE_CREATE_3D: {
        const { resource_id, format, width, height } = reader.struct(CreateResource3D);
        if (!resource_id || this.#resources.has(resource_id)) {
          return Response.ERR_INVALID_RESOURCE_ID;
        }
        if (!this.#renderer || !formats[format] || !width || !height) {
          return Response.ERR_INVALID_PARAMETER;
        }
        this.#renderer.create_resource(resource_id, format, width, height);
        this.#resources.set(resource_id, { rendered: true, blob: false });
        return Response.OK_NODATA;
      }
      case Command.UPDATE_CURSOR: {
        const { resource_id, hot_x, hot_y } = reader.struct(Cursor);
        this.#sink.cursor?.(this.#cursor_image(resource_id), hot_x, hot_y);
        return Response.OK_NODATA;
      }
      case Command.MOVE_CURSOR:
        // The host's own pointer is already where the guest was told it is.
        return Response.OK_NODATA;
      default:
        return Response.ERR_UNSPEC;
    }
  }

  #backing(reader: Reader, count: number) {
    return new Backing(
      this.#memory!,
      Array.from({ length: count }, () => reader.struct(MemoryEntry)),
    );
  }

  #set_scanout(scanout_id: number, resource_id: number, rect: Rect) {
    if (scanout_id !== 0) return Response.ERR_INVALID_SCANOUT_ID;
    if (resource_id === 0) {
      this.#blank();
      return Response.OK_NODATA;
    }
    if (!this.#resources.has(resource_id)) return Response.ERR_INVALID_RESOURCE_ID;
    this.#scanout = { resource_id, rect };
    return Response.OK_NODATA;
  }

  #blank() {
    this.#scanout = undefined;
    this.#sink.blank?.();
  }

  #cursor_image(resource_id: number) {
    const resource = this.#resources.get(resource_id);
    if (!resource) return null;
    if (!resource.blob) return resource.image ?? null;
    const image = create_picture(CURSOR_SIZE, CURSOR_SIZE);
    const size = { width: CURSOR_SIZE, height: CURSOR_SIZE };
    const layout = { format: 1, ...size, stride: CURSOR_SIZE * 4, offset: 0 };
    if (resource.backing) copy_pixels(resource.backing, layout, { x: 0, y: 0, ...size }, image);
    return image;
  }
}

/**
 * A virtio GPU with one display, visible in the guest as `/dev/dri/card0` and
 * `/dev/fb0`. Without a `renderer` the guest draws and `sink` shows.
 */
export function gpuDevice(options: GpuDeviceOptions): GpuDevice {
  const device = new VirtioGpu(options);
  return public_handle(device, {
    resize: (width: number, height: number) => device.resize(width, height),
  });
}
