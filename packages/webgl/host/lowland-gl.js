// SPDX-License-Identifier: MIT
// Runs guests' GL streams on Emscripten's GL-to-WebGL2 library.
//
// WebGL contexts cannot share objects, so every guest context ("client") runs
// on one WebGL2 context. Each has its own object tables, which keep clients
// from naming each other's objects, and its own state, which is replayed when
// the stream switches clients.
//
// Commands hold offsets that nothing checks, so each client also has its own
// heap. A bad offset reaches only what that client sent and received.
//
// The browser can take the WebGL context away, for example when the GPU's driver
// crashes, and then give it back empty. Clients that had it stay lost, as with
// any GPU: programs notice and make a new context. Resources belong to the
// kernel, which does not notice, so those come back blank. A compositor only
// notices when it next draws, so until then the host shows its own copy.
import decode from "./decode.gen.js";
import emscripten_gl from "./emscripten-gl.js";

const TABLES = [
  "buffers",
  "programs",
  "framebuffers",
  "renderbuffers",
  "textures",
  "shaders",
  "vaos",
  "queries",
  "samplers",
  "transformFeedbacks",
  "syncs",
];

// A heap has the batch that is running, its reply, then strings.
const STAGING = 17 << 20;
const REPLY = 32 << 20;
const STAGING_AT = 1 << 16;
const REPLY_AT = STAGING_AT + STAGING;
const STRINGS_AT = REPLY_AT + REPLY;
const HEAP_SIZE = STRINGS_AT + (1 << 20);

// How long a picture must stay before the host copies it, in milliseconds.
const STILL = 100;

// The resource that holds what the guest's CPU drew. The kernel's are positive.
const PICTURE = -1;

const make_heap = (size) => {
  const buffer = new ArrayBuffer(size);
  return {
    buffer,
    HEAPU8: new Uint8Array(buffer),
    HEAP32: new Int32Array(buffer),
    HEAPU32: new Uint32Array(buffer),
    HEAPF32: new Float32Array(buffer),
    top: STRINGS_AT,
  };
};

// What to remember about each command: 1 keys on its name alone, a prefix
// keys on its first argument too.
const STATE_KEYS = {
  glEnable: "cap",
  glDisable: "cap",
  glHint: "hint",
  glPixelStorei: "ps",
  glBindBuffer: "buf",
  glBindFramebuffer: "fb",
  glBindRenderbuffer: 1,
  glBindSampler: "smp",
  glBindBufferBase: "ubo",
  glBindBufferRange: "ubo",
  glBlendColor: 1,
  glBlendEquation: 1,
  glBlendEquationSeparate: 1,
  glBlendFunc: 1,
  glBlendFuncSeparate: 1,
  glClearColor: 1,
  glClearDepthf: 1,
  glClearStencil: 1,
  glColorMask: 1,
  glCullFace: 1,
  glDepthFunc: 1,
  glDepthMask: 1,
  glDepthRangef: 1,
  glFrontFace: 1,
  glLineWidth: 1,
  glPolygonOffset: 1,
  glSampleCoverage: 1,
  glScissor: 1,
  glViewport: 1,
  glUseProgram: 1,
  glBindVertexArray: 1,
  glActiveTexture: 1,
  glBindTexture: 1,
  glStencilFunc: 1,
  glStencilFuncSeparate: "sf",
  glStencilMask: 1,
  glStencilMaskSeparate: "sm",
  glStencilOp: 1,
  glStencilOpSeparate: "so",
  glVertexAttrib1f: "va",
  glVertexAttrib2f: "va",
  glVertexAttrib3f: "va",
  glVertexAttrib4f: "va",
  glVertexAttrib1fv: "va",
  glVertexAttrib2fv: "va",
  glVertexAttrib3fv: "va",
  glVertexAttrib4fv: "va",
};

export default function create_gl() {
  let GLctx, heap, HEAPU8, HEAP32, HEAPU32;
  const idle = make_heap(1 << 16);
  const malloc = (size) => {
    const at = heap.top;
    heap.top = (at + size + 15) & ~15;
    if (heap.top > heap.buffer.byteLength) throw new RangeError("too many GL strings");
    return at;
  };
  // What guest/gles.c adds to the browser's extensions.
  const get_extensions = () => {
    const names = lib.getEmscriptenSupportedExtensions(GLctx);
    return [
      ...names,
      ...names.map((name) => `GL_${name}`),
      "GL_OES_mapbuffer",
      "GL_OES_depth_texture",
      "GL_OES_standard_derivatives",
      "GL_OES_EGL_image",
      "GL_OES_EGL_image_external",
      "GL_EXT_texture_format_BGRA8888",
      "GL_EXT_unpack_subimage",
      "GL_KHR_robustness",
    ];
  };
  const lib = { ...emscripten_gl(malloc, get_extensions) };
  const { GL, UTF8ToString, stringToUTF8, lengthBytesUTF8, glReadPixels: read_pixels } = lib;

  const lg = {
    client: null,
    resources: new Map(),
    switches: 0,
    // Whether the browser took the context, and how often it has.
    gone: false,
    losses: 0,

    init(canvas) {
      const handle = GL.createContext(canvas, {
        majorVersion: 2,
        minorVersion: 0,
        alpha: false,
        depth: false,
        stencil: false,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
        enableExtensionsByDefault: true,
      });
      if (!handle) throw new Error("WebGL2 is not available");
      GL.makeContextCurrent(handle);
      lg.canvas = canvas;
      GLctx = GL.currentContext.GLctx;
      canvas.addEventListener("webglcontextlost", (event) => {
        event.preventDefault(); // or the browser never gives it back
        lg.lose();
      });
      canvas.addEventListener("webglcontextrestored", () => lg.restore());
      return GLctx;
    },

    lose() {
      if (lg.gone) return;
      lg.gone = true;
      lg.losses++;
      lg.client = null;
      lg.host = null;
      lg.fences.length = 0;
    },
    restore() {
      lg.gone = false;
      GL.currentContext.initExtensionsDone = false;
      GL.initExtensions(GL.currentContext);
      GL.lastError = 0;
      lg.forget();
      for (const [id, { width, height }] of [...lg.resources])
        if (id === PICTURE) lg.resources.delete(id);
        else lg.create_resource(id, width, height);
      if (lg.picture) lg.show_picture(lg.picture, { x: 0, y: 0, ...lg.picture });
    },
    // The browser says so some time after it happened.
    is_gone() {
      if (GLctx.isContextLost()) lg.lose();
      return lg.gone;
    },
    is_lost: (client) => lg.is_gone() || client.losses !== lg.losses,

    // Makes a client's heap the one that the library reads and writes.
    use(next) {
      if (heap === next) return;
      heap = next;
      ({ HEAPU8, HEAP32, HEAPU32 } = heap);
      lib.use(heap.buffer);
    },

    create(heap = make_heap(HEAP_SIZE)) {
      const tables = Object.fromEntries(TABLES.map((name) => [name, []]));
      // `state` maps a piece of context state to the last command that set it,
      // oldest first. `vao` stands in for the default vertex array.
      const gone = lg.is_gone();
      const client = {
        // A client that comes while the context is gone is lost from the start.
        losses: gone ? -1 : lg.losses,
        // Making it throws a RangeError when the browser has no memory left,
        // which the guest's eglCreateContext() reports.
        heap,
        // Strings that the library keeps in the heap.
        strings: { stringCache: {}, stringiCache: {} },
        tables,
        state: new Map(),
        units: new Map(),
        unit: 0x84c0,
        surfaces: new Map(),
        surface: null,
        resources: new Set(),
        vao: gone ? null : GLctx.createVertexArray(),
        program: 0,
      };
      if (client.vao) client.vao.name = 0;
      return client;
    },

    enter(client) {
      if (lg.client === client) return;
      lg.switches++;
      const old = lg.client;
      lg.client = client;
      lg.use(client.heap);
      Object.assign(GL, client.tables, client.strings);
      const gl = GLctx;
      if (old) lg.reset(old);
      gl.bindFramebuffer(0x8d40, client.surface?.framebuffer ?? null);
      gl.bindVertexArray(client.vao);
      // The staging area already holds the batch that comes next.
      const words = REPLY_AT >> 2;
      for (const command of client.state.values()) {
        HEAP32.set(command, words);
        decode(lib, heap, words, words + command.length, REPLY_AT, false);
      }
      for (const [key, name] of client.units) {
        gl.activeTexture(Math.floor(key / 65536));
        gl.bindTexture(key % 65536, GL.textures[name] ?? null);
      }
      gl.activeTexture(client.unit);
    },

    // Returns the context to its initial state, given who used it last.
    reset(old) {
      const gl = GLctx;
      for (const key of old.units.keys()) {
        gl.activeTexture(Math.floor(key / 65536));
        gl.bindTexture(key % 65536, null);
      }
      for (const cap of [0x0be2, 0x0b44, 0x0b71, 0x8037, 0x809e, 0x80a0, 0x0c11, 0x0b90, 0x8c89])
        gl.disable(cap);
      gl.enable(0x0bd0);
      gl.blendColor(0, 0, 0, 0);
      gl.blendEquation(0x8006);
      gl.blendFunc(1, 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(1);
      gl.clearStencil(0);
      gl.colorMask(true, true, true, true);
      gl.cullFace(0x0405);
      gl.depthFunc(0x0201);
      gl.depthMask(true);
      gl.depthRange(0, 1);
      gl.frontFace(0x0901);
      gl.lineWidth(1);
      gl.polygonOffset(0, 0);
      gl.stencilFunc(0x0207, 0, 0xffffffff);
      gl.stencilMask(0xffffffff);
      gl.stencilOp(0x1e00, 0x1e00, 0x1e00);
      gl.useProgram(null);
      for (const target of [0x8892, 0x8f36, 0x8f37, 0x88eb, 0x88ec, 0x8c8e, 0x8a11])
        gl.bindBuffer(target, null);
      gl.bindRenderbuffer(0x8d41, null);
      for (const [pname, value] of [
        [0x0d05, 4],
        [0x0d02, 0],
        [0x0d03, 0],
        [0x0d04, 0],
        [0x0cf5, 4],
        [0x0cf2, 0],
        [0x0cf3, 0],
        [0x0cf4, 0],
        [0x806d, 0],
        [0x806e, 0],
      ])
        gl.pixelStorei(pname, value);
      for (let unit = 0; unit < 16; unit++) gl.bindSampler(unit, null);
      lg.forget();
    },
    // What Emscripten remembers of the context's state.
    forget() {
      GLctx.currentProgram = 0;
      GLctx.currentPixelPackBufferBinding = GLctx.currentPixelUnpackBufferBinding = 0;
      GL.unpackAlignment = 4;
      GL.unpackRowLength = 0;
    },

    // Remembers the command in words [p, p + length) if it set state.
    record(client, name, p, length) {
      const arg = HEAP32[p + 1];
      if (name === "glBindTexture") {
        client.units.set(client.unit * 65536 + arg, HEAP32[p + 2]);
        return;
      }
      if (name === "glActiveTexture") {
        client.unit = arg;
        return;
      }
      // The vertex array, not the context, owns this binding.
      if (name === "glBindBuffer" && arg === 0x8893) return;
      const key = STATE_KEYS[name] === 1 ? name : STATE_KEYS[name] + arg;
      client.state.delete(key);
      client.state.set(key, HEAP32.slice(p, p + length));
    },

    // Copies chunks to the client's staging area and returns their length.
    stage(client, chunks) {
      lg.use(client.heap);
      let length = 0;
      for (const chunk of chunks) {
        if (length + chunk.byteLength > STAGING) throw new RangeError("GL batch is too large");
        HEAPU8.set(chunk, STAGING_AT + length);
        length += chunk.byteLength;
      }
      return length;
    },
    // Where to write the staged batch's reply, and its length.
    header: () => HEAPU32.slice(STAGING_AT >> 2, (STAGING_AT >> 2) + 2),
    // Runs the staged batch from `start` on and returns its reply, a view that
    // the next batch reuses. Its second word says whether the client is lost.
    run(client, start, length, reply_length) {
      const address = STAGING_AT + start;
      if (!lg.is_lost(client)) {
        if (lg.client === client) lg.rebind();
        else lg.enter(client);
        HEAPU8.fill(0, REPLY_AT, REPLY_AT + Math.min(reply_length, 4096));
        try {
          lg.commands += decode(lib, heap, address >> 2, (address + length) >> 2, REPLY_AT, true);
        } finally {
          lg.leave();
        }
      }
      if (lg.is_lost(client)) {
        HEAPU8.fill(0, REPLY_AT, REPLY_AT + reply_length);
        HEAPU32[(REPLY_AT >> 2) + 1] = 1;
      }
      return HEAPU8.subarray(REPLY_AT, REPLY_AT + reply_length);
    },
    // Between batches the canvas's own framebuffer stays bound. When WebKit
    // shows the canvas, it gives whichever is bound the canvas's next buffer.
    leave: () => GLctx.bindFramebuffer(0x8d40, null),
    commands: 0,
    frames: 0,
    // Unfinished batches on the GPU, oldest first.
    fences: [],

    // Resources: textures that clients share. Row 0 is the top of the image.
    create_resource(id, width, height) {
      if (lg.is_gone()) {
        lg.resources.set(id, { width, height });
        return;
      }
      const gl = GLctx;
      const texture = gl.createTexture(),
        framebuffer = gl.createFramebuffer();
      const bound = gl.getParameter(0x8069);
      gl.bindTexture(0x0de1, texture);
      gl.texStorage2D(0x0de1, 1, 0x8058, width, height);
      gl.texParameteri(0x0de1, 0x2801, 0x2601);
      gl.texParameteri(0x0de1, 0x2802, 0x812f);
      gl.texParameteri(0x0de1, 0x2803, 0x812f);
      gl.bindFramebuffer(0x8d40, framebuffer);
      gl.framebufferTexture2D(0x8d40, 0x8ce0, 0x0de1, texture, 0);
      gl.bindTexture(0x0de1, bound);
      lg.leave();
      texture.resource = id;
      texture.users = 1;
      lg.resources.set(id, { texture, framebuffer, width, height });
    },
    // Clients that still use the texture keep it alive.
    destroy_resource(id) {
      const { framebuffer, texture } = lg.resources.get(id);
      lg.resources.delete(id);
      if (lg.is_gone()) return;
      GLctx.deleteFramebuffer(framebuffer);
      lg.release(texture);
      lg.leave();
    },
    // Deletes a texture, or one user's hold on a resource's texture.
    release(texture) {
      if (!("resource" in texture) || --texture.users === 0) GLctx.deleteTexture(texture);
    },
    // The resource, if the client may use it.
    resource(id) {
      const resource = lg.client.resources.has(id) && lg.resources.get(id);
      if (!resource) throw new RangeError(`GL context cannot use resource ${id}`);
      return resource;
    },
    // Copies a whole framebuffer, upside down if asked.
    blit(from, to, width, height, flip) {
      const gl = GLctx;
      const scissor = gl.isEnabled(0x0c11);
      if (scissor) gl.disable(0x0c11);
      gl.bindFramebuffer(0x8ca8, from);
      gl.bindFramebuffer(0x8ca9, to);
      gl.blitFramebuffer(
        0,
        0,
        width,
        height,
        0,
        flip ? height : 0,
        width,
        flip ? 0 : height,
        0x4000,
        0x2600,
      );
      if (scissor) gl.enable(0x0c11);
    },
    show(framebuffer, width, height, flip, picture = null) {
      lg.picture = picture;
      if (lg.is_gone()) return;
      if (lg.canvas.width !== width || lg.canvas.height !== height) {
        lg.canvas.width = width;
        lg.canvas.height = height;
      }
      lg.blit(framebuffer, null, width, height, flip);
      lg.leave();
      lg.frames++;
      clearTimeout(lg.still);
      if (!picture) lg.still = setTimeout(lg.keep, STILL);
    },
    // Copies the picture on the canvas, for after a loss.
    async keep() {
      if (lg.is_gone()) return;
      const gl = GLctx;
      const { frames, losses } = lg;
      const { width, height } = lg.canvas;
      const buffer = gl.createBuffer();
      lg.enter((lg.host ??= lg.create(idle)));
      lg.leave();
      gl.bindBuffer(0x88eb, buffer);
      gl.bufferData(0x88eb, width * height * 4, 0x88e9);
      gl.readPixels(0, 0, width, height, 0x1908, 0x1401, 0);
      gl.bindBuffer(0x88eb, null);
      const fence = gl.fenceSync(0x9117, 0);
      gl.flush();
      while (losses === lg.losses && gl.clientWaitSync(fence, 0, 0) === 0x911b)
        await new Promise((resolve) => setTimeout(resolve, 5));
      if (lg.is_gone() || losses !== lg.losses) return;
      gl.deleteSync(fence);
      if (frames === lg.frames) {
        const data = new Uint8Array(width * height * 4);
        lg.enter((lg.host ??= lg.create(idle)));
        gl.bindBuffer(0x88eb, buffer);
        gl.getBufferSubData(0x88eb, 0, data);
        gl.bindBuffer(0x88eb, null);
        lg.picture = { width, height, data, bottom_up: true };
      }
      gl.deleteBuffer(buffer);
    },
    // Shows pixels drawn by the guest's CPU. `picture` always holds all of them.
    show_picture(picture, { x, y, width: w, height: h }) {
      if (lg.is_gone()) {
        lg.picture = picture;
        return;
      }
      const { width, height, data } = picture;
      lg.host ??= lg.create(idle);
      lg.enter(lg.host);
      const old = lg.resources.get(PICTURE);
      if (old?.width !== width || old.height !== height) {
        if (old) lg.destroy_resource(PICTURE);
        lg.create_resource(PICTURE, width, height);
        ((x = y = 0), (w = width), (h = height));
      }
      const gl = GLctx,
        { texture, framebuffer } = lg.resources.get(PICTURE);
      gl.activeTexture(0x84c0);
      gl.bindTexture(0x0de1, texture);
      gl.pixelStorei(0x0cf2, width);
      gl.pixelStorei(0x0cf3, y);
      gl.pixelStorei(0x0cf4, x);
      gl.texSubImage2D(
        0x0de1,
        0,
        x,
        y,
        w,
        h,
        0x1908,
        0x1401,
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      );
      for (const pname of [0x0cf2, 0x0cf3, 0x0cf4]) gl.pixelStorei(pname, 0);
      gl.bindTexture(0x0de1, null);
      lg.show(framebuffer, width, height, !picture.bottom_up, picture);
    },

    destroy(client) {
      if (lg.is_lost(client)) {
        lg.use(idle);
        return; // the browser deleted its objects
      }
      lg.enter(client);
      const gl = GLctx;
      const kinds = {
        buffers: "Buffer",
        programs: "Program",
        framebuffers: "Framebuffer",
        renderbuffers: "Renderbuffer",
        textures: "Texture",
        shaders: "Shader",
        vaos: "VertexArray",
        queries: "Query",
        samplers: "Sampler",
        transformFeedbacks: "TransformFeedback",
        syncs: "Sync",
      };
      client.state.clear();
      for (const texture of client.tables.textures) if (texture) lg.release(texture);
      client.tables.textures.length = 0;
      for (const { image } of client.tables.renderbuffers.filter(Boolean))
        if (image) lg.release(image);
      for (const [table, kind] of Object.entries(kinds))
        for (const id in client.tables[table])
          if (client.tables[table][id]) gl[`delete${kind}`](client.tables[table][id]);
      for (const id of [...client.surfaces.keys()]) lib.lgDestroySurface(id);
      gl.deleteVertexArray(client.vao);
      lg.reset(client);
      // Leave no error for another client. Between live clients an error can
      // still reach the wrong one: asking at every switch would stall the page.
      lg.leave();
      while (gl.getError());
      GL.lastError = 0;
      lg.client = null;
      lg.use(idle); // so that the client's heap can be collected
    },

    generate(n, names, table, create) {
      for (let i = 0; i < n; i++) {
        const name = HEAP32[(names >> 2) + i];
        const object = GLctx[create]();
        if (!object) continue;
        object.name = name;
        table[name] = object;
      }
    },
    rebind() {
      const { state, surface } = lg.client;
      GLctx.bindFramebuffer(0x8d40, surface?.framebuffer ?? null);
      for (const [key, command] of state)
        if (key.startsWith("fb")) lib.glBindFramebuffer(command[1], command[2]);
    },
    // Whether framebuffer 0, which is really the surface's, is bound for drawing.
    on_surface: () => GLctx.getParameter(0x8ca6) === (lg.client.surface?.framebuffer ?? null),
  };

  // The decoder's calls that Emscripten lacks, or that work differently here.
  Object.assign(lib, {
    record: (name, p, length) => lg.record(lg.client, name, p, length),
    // Objects take the names the guest chose.
    glGenBuffers: (n, names) => lg.generate(n, names, GL.buffers, "createBuffer"),
    glGenTextures: (n, names) => lg.generate(n, names, GL.textures, "createTexture"),
    glGenFramebuffers: (n, names) => lg.generate(n, names, GL.framebuffers, "createFramebuffer"),
    glGenRenderbuffers: (n, names) => lg.generate(n, names, GL.renderbuffers, "createRenderbuffer"),
    glGenVertexArrays: (n, names) => lg.generate(n, names, GL.vaos, "createVertexArray"),
    glGenQueries: (n, names) => lg.generate(n, names, GL.queries, "createQuery"),
    glGenSamplers: (n, names) => lg.generate(n, names, GL.samplers, "createSampler"),
    glGenTransformFeedbacks: (n, names) =>
      lg.generate(n, names, GL.transformFeedbacks, "createTransformFeedback"),
    lgCreateShader: (type, id) => {
      GL.shaders[id] = GLctx.createShader(type);
    },
    lgCreateProgram: (id) => {
      const program = GLctx.createProgram();
      program.name = id;
      // What Emscripten's own glCreateProgram sets up for uniform lookups.
      program.maxUniformLength = program.maxAttributeLength = program.maxUniformBlockNameLength = 0;
      program.uniformIdCounter = 1;
      GL.programs[id] = program;
      GL.counter = Math.max(GL.counter, id + 1);
    },
    lgFenceSync: (id) => {
      const sync = GLctx.fenceSync(0x9117, 0);
      sync.name = id;
      GL.syncs[id] = sync;
    },
    lgShaderSource: (name, source) => {
      const shader = GL.shaders[name];
      shader.original = UTF8ToString(source);
      shader.translated = false;
      GLctx.shaderSource(shader, shader.original);
    },
    // WebGL limits loops and indexing in GLSL ES 1.00 to what its specification
    // requires, while OpenGL ES drivers take more, so compile old shaders as
    // GLSL ES 3.00. The original is the fallback when the translation fails.
    // External textures are ordinary ones here.
    target: (p) => {
      if (HEAP32[p + 1] === 0x8d65) HEAP32[p + 1] = 0x0de1;
    },
    // WebGL has no BGRA, so swaps the channels of an upload's inline pixels.
    bgra: (p, length) => {
      if (HEAP32[p + 7] !== 0x80e1) return;
      HEAP32[p + 7] = 0x1908;
      if (HEAP32[p + 3] === 0x80e1) HEAP32[p + 3] = 0x1908;
      const offset = HEAP32[p + 10];
      if (HEAP32[p + 9] === 0 || !offset) return;
      for (let i = p + (offset >> 2); i < p + length; i++) {
        const pixel = HEAPU32[i];
        HEAPU32[i] = (pixel & 0xff00ff00) | ((pixel >>> 16) & 0xff) | ((pixel & 0xff) << 16);
      }
    },
    translate: (shader) => {
      const source = shader.original;
      const version = /^\s*#version\s+(\d+)/m.exec(source);
      if (version && version[1] !== "100") return null;
      // Names that 3.00 reserves. Renaming a uniform would hide it.
      const code = source.replace(/\/\*[^]*?\*\/|\/\/.*/g, "");
      if (/\b(texture|sample|flat|smooth|centroid|layout|switch|case|default|uint)\b/.test(code))
        return null;
      const fragment = GLctx.getShaderParameter(shader, 0x8b4f) === 0x8b30;
      const defines = [
        "#version 300 es",
        "#define texture2D texture",
        "#define textureCube texture",
        "#define texture2DProj textureProj",
        "#define texture2DLod textureLod",
        "#define texture2DLodEXT textureLod",
        "#define texture2DProjLod textureProjLod",
        "#define textureCubeLod textureLod",
        "#define textureCubeLodEXT textureLod",
        "#define texture2DGradEXT textureGrad",
        "#define samplerExternalOES sampler2D",
        "#define lg_derivatives 1",
      ];
      if (fragment) {
        defines.push("#define varying in", "#define gl_FragDepthEXT gl_FragDepth");
        if (/\bgl_FragData\b/.test(code)) {
          const count =
            1 + Math.max(0, ...[...code.matchAll(/\bgl_FragData\s*\[\s*(\d+)/g)].map((m) => +m[1]));
          defines.push("#define gl_FragData lg_FragData", `out highp vec4 lg_FragData[${count}];`);
        } else {
          defines.push("#define gl_FragColor lg_FragColor", "out highp vec4 lg_FragColor;");
        }
      } else {
        defines.push("#define attribute in", "#define varying out");
      }
      const body = source
        .replace(/^\s*#version.*$/m, "")
        .replace(/^\s*#extension.*$/gm, "")
        .replace(/\bGL_OES_standard_derivatives\b/g, "lg_derivatives");
      return `${defines.join("\n")}\n#line 1\n${body}`;
    },
    glCompileShader: (name) => {
      const shader = GL.shaders[name];
      const translated = shader.original && lib.translate(shader);
      shader.translated = !!translated;
      if (translated) GLctx.shaderSource(shader, translated);
      GLctx.compileShader(shader);
    },
    untranslate: (shader) => {
      console.debug("GLSL translation dropped:", GLctx.getShaderInfoLog(shader));
      shader.translated = false;
      GLctx.shaderSource(shader, shader.original);
      GLctx.compileShader(shader);
    },
    glLinkProgram: (name) => {
      const program = GL.programs[name];
      // Both stages must be the same version.
      const shaders = GLctx.getAttachedShaders(program);
      const old = (shader) => !shader.translated && !/^\s*#version\s+300/m.test(shader.original);
      if (shaders.some(old))
        for (const shader of shaders) if (shader.translated) lib.untranslate(shader);
      GLctx.linkProgram(program);
      // As in Emscripten's glLinkProgram: forget the old uniform locations.
      program.uniformLocsById = 0;
      program.uniformSizeAndIdsByName = {};
    },
    // Emscripten counts UTF-16 units, not bytes, in the lengths.
    glGetShaderiv: (name, pname, out) => {
      const shader = GL.shaders[name];
      const text =
        pname === 0x8b84
          ? GLctx.getShaderInfoLog(shader)
          : pname === 0x8b88
            ? shader.original
            : null;
      if (pname === 0x8b81 && shader.translated && !GLctx.getShaderParameter(shader, pname))
        lib.untranslate(shader);
      HEAP32[out >> 2] =
        pname === 0x8b84 || pname === 0x8b88
          ? text
            ? lengthBytesUTF8(text) + 1
            : 0
          : Number(GLctx.getShaderParameter(shader, pname));
    },
    glGetShaderSource: (name, size, length, out) => {
      const written = stringToUTF8(GL.shaders[name].original ?? "", out, size);
      if (length) HEAP32[length >> 2] = written;
    },
    sized: (internal, format, type) => {
      if (internal !== format) return internal;
      if (format === 0x1902) return type === 0x1403 ? 0x81a5 : type === 0x1405 ? 0x81a6 : 0x8cac;
      if (format === 0x84f9) return 0x88f0;
      if (type === 0x1406 || type === 0x8d61)
        return (
          { 0x1908: [0x8814, 0x881a], 0x1907: [0x8815, 0x881b] }[format]?.[
            type === 0x1406 ? 0 : 1
          ] ?? internal
        );
      return internal;
    },
    lgTransformFeedbackVaryings: (program, mode, size, names) => {
      const list = [];
      for (let at = names; at < names + size - 1; at += lengthBytesUTF8(list.at(-1)) + 1)
        list.push(UTF8ToString(at));
      GLctx.transformFeedbackVaryings(GL.programs[program], list, mode);
    },
    lgGetString: (name, size, out) => {
      stringToUTF8(UTF8ToString(lib.glGetString(name)), out, size);
    },
    lgGetStringi: (name, index, size, out) => {
      stringToUTF8(UTF8ToString(lib.glGetStringi(name, index)), out, size);
    },
    // Emscripten sizes the result by the settings for uploads.
    glReadPixels: (...args) => {
      const { unpackAlignment, unpackRowLength } = GL;
      Object.assign(GL, { unpackAlignment: 4, unpackRowLength: 0 });
      read_pixels(...args);
      Object.assign(GL, { unpackAlignment, unpackRowLength });
    },
    // Returns how many values it wrote, as floats or integers.
    lgGetUniform: (program, location, type, out) => {
      program = GL.programs[program];
      const at = lib.webglGetProgramUniformLocation(program, location);
      const values = at
        ? [GLctx.getUniform(program, at)].flatMap((value) => (value.length ? [...value] : value))
        : [];
      if (!at) GL.recordError(0x0502);
      if (type === 0x1406) heap.HEAPF32.set(values, out >> 2);
      else HEAP32.set(values.map(Math.round), out >> 2);
      return values.length;
    },
    lgGetBufferSubData: (target, offset, size, out) =>
      GLctx.getBufferSubData(target, offset, HEAPU8, out, size),
    lgReadPixelsToBuffer: (x, y, width, height, format, type, offset) =>
      GLctx.readPixels(x, y, width, height, format, type, offset),
    lgSync: () => {
      // gl.finish() does not wait in browsers. Reading a pixel does.
      GLctx.finish();
      return 1;
    },

    // Framebuffer 0 and vertex array 0 are the client's own objects.
    glBindFramebuffer: (target, name) =>
      GLctx.bindFramebuffer(
        target,
        name ? GL.framebuffers[name] : (lg.client.surface?.framebuffer ?? null),
      ),
    glBindVertexArray: (name) => GLctx.bindVertexArray(name ? GL.vaos[name] : lg.client.vao),
    glDeleteVertexArrays: (n, names) => {
      for (let i = 0; i < n; i++) {
        const name = HEAP32[(names >> 2) + i];
        const vao = GL.vaos[name];
        if (!name || !vao) continue;
        if (GLctx.getParameter(0x85b5) === vao) GLctx.bindVertexArray(lg.client.vao);
        GLctx.deleteVertexArray(vao);
        GL.vaos[name] = null;
      }
    },
    glDeleteFramebuffers: (n, names) => {
      for (let i = 0; i < n; i++) {
        const name = HEAP32[(names >> 2) + i];
        if (!name || !GL.framebuffers[name]) continue;
        GLctx.deleteFramebuffer(GL.framebuffers[name]);
        GL.framebuffers[name] = null;
        for (const key of ["fb36160", "fb36009", "fb36008"])
          if (lg.client.state.get(key)?.[2] === name) lg.client.state.delete(key);
      }
      lg.rebind();
    },
    glDrawBuffers: (n, names) =>
      GLctx.drawBuffers(
        Array.from(HEAP32.subarray(names >> 2, (names >> 2) + n), (name) =>
          name === 0x0405 ? 0x8ce0 : name,
        ),
      ),
    glReadBuffer: (name) => GLctx.readBuffer(name === 0x0405 ? 0x8ce0 : name),
    attachments: (n, names) =>
      Array.from(
        HEAP32.subarray(names >> 2, (names >> 2) + n),
        (name) => ({ 0x1800: 0x8ce0, 0x1801: 0x8d00, 0x1802: 0x8d20 })[name] ?? name,
      ),
    glInvalidateFramebuffer: (target, n, names) =>
      GLctx.invalidateFramebuffer(target, lib.attachments(n, names)),

    // An EGL surface: a texture, so that other clients can use it, plus depth.
    lgSurface: (id, width, height) => {
      const gl = GLctx;
      const surface = {
        width,
        height,
        framebuffer: gl.createFramebuffer(),
        texture: gl.createTexture(),
        depth: gl.createRenderbuffer(),
      };
      surface.framebuffer.name = 0;
      const texture = gl.getParameter(0x8069),
        renderbuffer = gl.getParameter(0x8ca7);
      gl.bindTexture(0x0de1, surface.texture);
      gl.texStorage2D(0x0de1, 1, 0x8058, width, height);
      gl.texParameteri(0x0de1, 0x2801, 0x2601);
      gl.texParameteri(0x0de1, 0x2802, 0x812f);
      gl.texParameteri(0x0de1, 0x2803, 0x812f);
      gl.bindRenderbuffer(0x8d41, surface.depth);
      gl.renderbufferStorage(0x8d41, 0x88f0, width, height);
      gl.bindFramebuffer(0x8d40, surface.framebuffer);
      gl.framebufferTexture2D(0x8d40, 0x8ce0, 0x0de1, surface.texture, 0);
      gl.framebufferRenderbuffer(0x8d40, 0x821a, 0x8d41, surface.depth);
      gl.bindTexture(0x0de1, texture);
      gl.bindRenderbuffer(0x8d41, renderbuffer);
      lg.client.surfaces.set(id, surface);
      lg.rebind();
    },
    lgDestroySurface: (id) => {
      const surface = lg.client.surfaces.get(id);
      if (!surface) return;
      if (lg.client.surface === surface) lg.client.surface = null;
      lg.client.surfaces.delete(id);
      GLctx.deleteFramebuffer(surface.framebuffer);
      GLctx.deleteTexture(surface.texture);
      GLctx.deleteRenderbuffer(surface.depth);
      lg.rebind();
    },
    lgMakeCurrent: (id) => {
      lg.client.surface = lg.client.surfaces.get(id) ?? null;
      lg.rebind();
    },
    lgSwap: (id, target) => {
      const surface = lg.client.surfaces.get(id);
      if (!surface) return;
      const { framebuffer, width, height } = surface;
      if (target) lg.blit(framebuffer, lg.resource(target).framebuffer, width, height, true);
      else lg.show(framebuffer, width, height, false);
      lg.rebind();
    },

    // The bound texture's name becomes the resource's texture.
    lgImageTexture: (target, id) => {
      const { texture } = lg.resource(id);
      const name = lg.client.units.get(lg.client.unit * 65536 + target);
      if (!name) return;
      texture.users++;
      if (GL.textures[name]) lg.release(GL.textures[name]);
      GL.textures[name] = texture;
      GLctx.bindTexture(target, texture);
    },
    // WebGL cannot back a renderbuffer with a texture, so attach the texture.
    lgImageRenderbuffer: (id) => {
      const renderbuffer = GLctx.getParameter(0x8ca7);
      const { texture } = lg.resource(id);
      if (!renderbuffer) return;
      texture.users++;
      if (renderbuffer.image) lg.release(renderbuffer.image);
      renderbuffer.image = texture;
    },
    glFramebufferRenderbuffer: (target, attachment, kind, name) => {
      const renderbuffer = name ? GL.renderbuffers[name] : null;
      if (renderbuffer?.image)
        GLctx.framebufferTexture2D(target, attachment, 0x0de1, renderbuffer.image, 0);
      else GLctx.framebufferRenderbuffer(target, attachment, kind, renderbuffer);
    },
    glDeleteTextures: (n, names) => {
      for (let i = 0; i < n; i++) {
        const name = HEAP32[(names >> 2) + i];
        const texture = GL.textures[name];
        if (!texture) continue;
        lg.release(texture);
        GL.textures[name] = null;
      }
    },
    glDeleteRenderbuffers: (n, names) => {
      for (let i = 0; i < n; i++) {
        const name = HEAP32[(names >> 2) + i];
        const renderbuffer = GL.renderbuffers[name];
        if (!renderbuffer) continue;
        if (renderbuffer.image) lg.release(renderbuffer.image);
        GLctx.deleteRenderbuffer(renderbuffer);
        GL.renderbuffers[name] = null;
      }
    },
  });
  lg.use(idle);
  return lg;
}
