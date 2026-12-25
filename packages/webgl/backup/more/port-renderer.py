import re
p='packages/lowland/src/devices/gpu.ts'
s=open(p).read()
def sub(a,b,n=1):
    global s
    assert s.count(a)==n,(s.count(a),a)
    s=s.replace(a,b)
sub('''<<<<<<< HEAD
        if (this.#scanout === resource_id) this.#blank();
=======
        if (resource?.rendered) this.#renderer!.destroy_resource(resource_id);
        if (this.#scanout?.resource_id === resource_id) this.#blank();
>>>>>>> 06fac7b8 (lowland: let a renderer give virtio-gpu 3D contexts)
''','''        if (this.#scanout === resource_id) this.#blank();
        if (resource?.rendered) this.#renderer!.destroy_resource(resource_id);
''')
sub('''<<<<<<< HEAD
        if (this.#scanout === resource_id) this.#sink.present(image, dirty);
=======
''','')
sub('>>>>>>> 06fac7b8 (lowland: let a renderer give virtio-gpu 3D contexts)\n','')
sub('this.#scanout?.resource_id === resource_id','this.#scanout === resource_id')
# never handled
sub('  TRANSFER_TO_HOST_3D: 0x0205,\n  TRANSFER_FROM_HOST_3D: 0x0206,\n','')
# a context must exist before anything is attached to it
sub('''        const attach = type === Command.CTX_ATTACH_RESOURCE;
        resource.contexts ??= new Set();
        if (attach) resource.contexts.add(context_id);
        else resource.contexts.delete(context_id);
        // The driver detaches files that never made a context.
        if (resource.rendered && this.#contexts.has(context_id)) {
          if (attach) this.#renderer!.attach_resource(context_id, resource_id);
          else this.#renderer!.detach_resource(context_id, resource_id);
        }
        return Response.OK_NODATA;
''','''        if (type === Command.CTX_DETACH_RESOURCE) {
          // The driver also sends this for files that never made a context.
          if (resource.contexts.delete(context_id) && resource.rendered) {
            this.#renderer!.detach_resource(context_id, resource_id);
          }
          return Response.OK_NODATA;
        }
        if (!this.#contexts.has(context_id)) return Response.ERR_INVALID_CONTEXT_ID;
        if (resource.rendered) this.#renderer!.attach_resource(context_id, resource_id);
        resource.contexts.add(context_id);
        return Response.OK_NODATA;
''')
sub('for (const { contexts } of this.#resources.values()) contexts?.delete(context_id);','for (const { contexts } of this.#resources.values()) contexts.delete(context_id);')
sub('''  /** Contexts it is attached to. */
  contexts?: Set<number>;
''','''  /** The 3D contexts that may name it. */
  contexts: Set<number>;
''')
sub('''  /** Set when the renderer holds the contents. */
  rendered?: boolean;
''','''  /** Whether the renderer holds the contents. */
  rendered?: boolean;
''')
sub('''          image: create_picture(width, height),
          blob: false,
''','''          image: create_picture(width, height),
          blob: false,
          contexts: new Set(),
''')
sub('''          backing: this.#backing(reader, nr_entries),
          blob: true,
''','''          backing: this.#backing(reader, nr_entries),
          blob: true,
          contexts: new Set(),
''')
sub('{ rendered: true, blob: false }','{ rendered: true, blob: false, contexts: new Set() }')
sub('!contexts?.has(context_id)','!contexts?.has(context_id)')
# fences
sub('''    if (result instanceof Promise) this.spawn(result.catch(refusal).then(respond));
    else respond(result);
  }
''','''
    // A fence tells the driver that every earlier one on its timeline is done
    // too, so a response waits for those before it.
    const fenced = (header.flags & FLAG_FENCE) !== 0;
    const timeline =
      header.flags & FLAG_RING_IDX ? `${header.ctx_id}:${header.ring_idx}` : "device";
    const earlier = fenced ? this.#timelines.get(timeline) : undefined;
    if (!(result instanceof Promise) && !earlier) {
      respond(result);
      return;
    }
    const done = Promise.all([Promise.resolve(result).catch(refusal), earlier]).then(([reply]) =>
      respond(reply),
    );
    this.spawn(done);
    if (!fenced) return;
    const settled = done
      .catch(() => {})
      .then(() => {
        if (this.#timelines.get(timeline) === settled) this.#timelines.delete(timeline);
      });
    this.#timelines.set(timeline, settled);
  }
''')
sub('''  readonly #contexts = new Set<number>();
''','''  readonly #contexts = new Set<number>();
  /** When each timeline's last unsignaled fence signals. */
  readonly #timelines = new Map<string, Promise<void>>();
''')
sub('''    this.#contexts.clear();
''','''    this.#contexts.clear();
    this.#timelines.clear();
''')
sub('''   * Runs a command buffer. Its fence signals when this returns, or when the
   * promise it returns settles. `buffer` finds guest memory by resource.
''','''   * Runs a command buffer. Its fence signals when this returns, or when the
   * promise it returns settles, but never before earlier fences on the same
   * ring. `buffer` finds guest memory by resource. Write to it before
   * returning: the guest may reuse the memory if it resets the device.
''')
open(p,'w').write(s)
p='packages/lowland/src/machine/index.ts'
s=open(p).read()
sub('''  type GpuDeviceOptions,
  type Picture,
''','''  type GpuDeviceOptions,
  type GpuRenderer,
  type GuestBuffer,
  type Picture,
''')
open(p,'w').write(s)
