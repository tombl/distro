// SPDX-License-Identifier: MIT
// Runs guests' GL streams on Emscripten's GL-to-WebGL2 library. Linked into the
// module by emcc after decode.gen.js; see build.sh.
//
// WebGL contexts cannot share objects, so every guest context ("client") runs
// on one WebGL2 context. Each has its own object tables, which keep clients
// from naming each other's objects, and its own state, which is replayed when
// the stream switches clients.
//
// Commands hold offsets that nothing checks, so each client also has its own
// heap. A bad offset reaches only what that client sent and received.
addToLibrary({
  $lg__deps: ["$GL", "$lg_decode", "$lg_names", "$lg_state_key", "malloc", "glUseProgram"],
  $lg__postset: "Module['lg'] = lg;",
  $lg: {
    TABLES: [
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
    ],
    STAGING: 17 << 20,
    REPLY: 32 << 20,
    client: null,
    resources: new Map(),
    switches: 0,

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
      lg.heap = HEAPU8.buffer;
      lg.staging = _malloc(lg.STAGING);
      lg.reply = _malloc(lg.REPLY);
      return GLctx;
    },

    // Makes a client's heap the one that the library reads and writes.
    use({ heap }) {
      if (HEAPU8.buffer === heap) return;
      HEAP8 = new Int8Array(heap);
      HEAPU8 = new Uint8Array(heap);
      HEAP16 = new Int16Array(heap);
      HEAPU16 = new Uint16Array(heap);
      HEAP32 = new Int32Array(heap);
      HEAPU32 = new Uint32Array(heap);
      HEAPF32 = new Float32Array(heap);
    },

    create(heap = new ArrayBuffer(lg.heap.byteLength)) {
      const tables = Object.fromEntries(lg.TABLES.map((name) => [name, []]));
      // `state` maps a piece of context state to the last command that set it,
      // oldest first. `vao` stands in for the default vertex array.
      const client = {
        // As large as the module's own, whose addresses it shares. Throws a
        // RangeError, which the guest's eglCreateContext() reports, when the
        // browser has no memory left.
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
        vao: GLctx.createVertexArray(),
        program: 0,
      };
      client.vao.name = 0;
      return client;
    },

    enter(client) {
      if (lg.client === client) return;
      lg.switches++;
      const old = lg.client;
      lg.client = client;
      lg.use(client);
      Object.assign(GL, client.tables, client.strings);
      const gl = GLctx;
      if (old) lg.reset(old);
      gl.bindFramebuffer(0x8d40, client.surface?.framebuffer ?? null);
      gl.bindVertexArray(client.vao);
      // The staging area already holds the batch that comes next.
      const words = lg.reply >> 2;
      for (const command of client.state.values()) {
        HEAP32.set(command, words);
        lg_decode(words, words + command.length, lg.reply, false);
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
      gl.currentProgram = 0;
      for (const target of [0x8892, 0x8f36, 0x8f37, 0x88eb, 0x88ec, 0x8c8e, 0x8a11])
        gl.bindBuffer(target, null);
      gl.currentPixelPackBufferBinding = gl.currentPixelUnpackBufferBinding = 0;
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
      GL.unpackAlignment = 4;
      GL.unpackRowLength = 0;
      for (let unit = 0; unit < 16; unit++) gl.bindSampler(unit, null);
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
      const key = lg_state_key[name] === 1 ? name : lg_state_key[name] + arg;
      client.state.delete(key);
      client.state.set(key, HEAP32.slice(p, p + length));
    },

    // Runs one batch and returns its reply, a view that the next batch reuses.
    execute(client, batch, reply_length) {
      if (batch.byteLength > lg.STAGING) throw new Error("GL batch is too large");
      lg.use(client);
      HEAPU8.set(batch, lg.staging);
      return lg.run(client, lg.staging, batch.byteLength, reply_length);
    },
    // Copies chunks to the client's staging area and returns their length.
    stage(client, chunks) {
      lg.use(client);
      let length = 0;
      for (const chunk of chunks) {
        if (length + chunk.byteLength > lg.STAGING) throw new RangeError("GL batch is too large");
        HEAPU8.set(chunk, lg.staging + length);
        length += chunk.byteLength;
      }
      return length;
    },
    // Where to write the staged batch's reply, and its length.
    header: () => HEAPU32.slice(lg.staging >> 2, (lg.staging >> 2) + 2),
    // The same as execute(), for a batch that is already in the heap.
    run(client, address, length, reply_length) {
      if (lg.client === client) lg.rebind();
      else lg.enter(client);
      HEAPU8.fill(0, lg.reply, lg.reply + Math.min(reply_length, 4096));
      try {
        lg.commands += lg_decode(address >> 2, (address + length) >> 2, lg.reply, true);
      } finally {
        lg.leave();
      }
      return HEAPU8.subarray(lg.reply, lg.reply + reply_length);
    },
    // Between batches the canvas's own framebuffer stays bound. When WebKit
    // shows the canvas, it gives whichever is bound the canvas's next buffer.
    leave: () => GLctx.bindFramebuffer(0x8d40, null),
    commands: 0,
    frames: 0,

    // Resources: textures that clients share. Row 0 is the top of the image.
    create_resource(id, width, height) {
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
    show(framebuffer, width, height, flip) {
      if (lg.canvas.width !== width || lg.canvas.height !== height) {
        lg.canvas.width = width;
        lg.canvas.height = height;
      }
      lg.blit(framebuffer, null, width, height, flip);
      lg.leave();
      lg.frames++;
    },
    // Shows pixels drawn by the guest's CPU.
    show_picture({ width, height, data }, { x, y, width: w, height: h }) {
      lg.host ??= lg.create(lg.heap);
      lg.enter(lg.host);
      if (lg.picture?.width !== width || lg.picture.height !== height) {
        if (lg.picture) lg.destroy_resource(-1);
        lg.create_resource(-1, width, height);
        lg.picture = { width, height };
        ((x = y = 0), (w = width), (h = height));
      }
      const gl = GLctx,
        { texture, framebuffer } = lg.resources.get(-1);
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
      lg.show(framebuffer, width, height, true);
    },

    destroy(client) {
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
      for (const id of [...client.surfaces.keys()]) _lgDestroySurface(id);
      gl.deleteVertexArray(client.vao);
      lg.reset(client);
      // Leave no error for another client. Between live clients an error can
      // still reach the wrong one: asking at every switch would stall the page.
      lg.leave();
      while (gl.getError());
      GL.lastError = 0;
      lg.client = null;
      lg.use(lg); // so that the client's heap can be collected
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
        if (key.startsWith("fb")) _glBindFramebuffer(command[1], command[2]);
    },
    // Whether framebuffer 0, which is really the surface's, is bound for drawing.
    on_surface: () => GLctx.getParameter(0x8ca6) === (lg.client.surface?.framebuffer ?? null),
  },

  // What to remember about each command: 1 keys on its name alone, a prefix
  // keys on its first argument too.
  $lg_state_key: {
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
  },

  // Objects take the names the guest chose.
  glGenBuffers__deps: ["$lg"],
  glGenBuffers: (n, names) => lg.generate(n, names, GL.buffers, "createBuffer"),
  glGenTextures__deps: ["$lg"],
  glGenTextures: (n, names) => lg.generate(n, names, GL.textures, "createTexture"),
  glGenFramebuffers__deps: ["$lg"],
  glGenFramebuffers: (n, names) => lg.generate(n, names, GL.framebuffers, "createFramebuffer"),
  glGenRenderbuffers__deps: ["$lg"],
  glGenRenderbuffers: (n, names) => lg.generate(n, names, GL.renderbuffers, "createRenderbuffer"),
  glGenVertexArrays__deps: ["$lg"],
  glGenVertexArrays: (n, names) => lg.generate(n, names, GL.vaos, "createVertexArray"),
  glGenQueries__deps: ["$lg"],
  glGenQueries: (n, names) => lg.generate(n, names, GL.queries, "createQuery"),
  glGenSamplers__deps: ["$lg"],
  glGenSamplers: (n, names) => lg.generate(n, names, GL.samplers, "createSampler"),
  glGenTransformFeedbacks__deps: ["$lg"],
  glGenTransformFeedbacks: (n, names) =>
    lg.generate(n, names, GL.transformFeedbacks, "createTransformFeedback"),
  lgCreateShader__deps: ["$GL"],
  lgCreateShader: (type, id) => {
    GL.shaders[id] = GLctx.createShader(type);
  },
  lgCreateProgram__deps: ["$GL"],
  lgCreateProgram: (id) => {
    const program = GLctx.createProgram();
    program.name = id;
    // What Emscripten's own glCreateProgram sets up for uniform lookups.
    program.maxUniformLength = program.maxAttributeLength = program.maxUniformBlockNameLength = 0;
    program.uniformIdCounter = 1;
    GL.programs[id] = program;
    GL.counter = Math.max(GL.counter, id + 1);
  },
  lgFenceSync__deps: ["$GL"],
  lgFenceSync: (id) => {
    const sync = GLctx.fenceSync(0x9117, 0);
    sync.name = id;
    GL.syncs[id] = sync;
  },
  lgShaderSource__deps: ["$GL"],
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
  $lg_target: (p) => {
    if (HEAP32[p + 1] === 0x8d65) HEAP32[p + 1] = 0x0de1;
  },
  // WebGL has no BGRA, so swaps the channels of an upload's inline pixels.
  $lg_bgra: (p, length) => {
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
  $lg_translate: (shader) => {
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
  glCompileShader__deps: ["$GL", "$lg_translate"],
  glCompileShader: (name) => {
    const shader = GL.shaders[name];
    const translated = shader.original && lg_translate(shader);
    shader.translated = !!translated;
    if (translated) GLctx.shaderSource(shader, translated);
    GLctx.compileShader(shader);
  },
  $lg_untranslate: (shader) => {
    console.debug("GLSL translation dropped:", GLctx.getShaderInfoLog(shader));
    shader.translated = false;
    GLctx.shaderSource(shader, shader.original);
    GLctx.compileShader(shader);
  },
  glLinkProgram__deps: ["$GL", "$lg_untranslate"],
  glLinkProgram: (name) => {
    const program = GL.programs[name];
    // Both stages must be the same version.
    const shaders = GLctx.getAttachedShaders(program);
    const old = (shader) => !shader.translated && !/^\s*#version\s+300/m.test(shader.original);
    if (shaders.some(old))
      for (const shader of shaders) if (shader.translated) lg_untranslate(shader);
    GLctx.linkProgram(program);
    // As in Emscripten's glLinkProgram: forget the old uniform locations.
    program.uniformLocsById = 0;
    program.uniformSizeAndIdsByName = {};
  },
  // Emscripten counts UTF-16 units, not bytes, in the lengths.
  glGetShaderiv__deps: ["$GL", "$lg_untranslate"],
  glGetShaderiv: (name, pname, out) => {
    const shader = GL.shaders[name];
    const text =
      pname === 0x8b84 ? GLctx.getShaderInfoLog(shader) : pname === 0x8b88 ? shader.original : null;
    if (pname === 0x8b81 && shader.translated && !GLctx.getShaderParameter(shader, pname))
      lg_untranslate(shader);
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
  $lg_sized: (internal, format, type) => {
    if (internal !== format) return internal;
    if (format === 0x1902) return type === 0x1403 ? 0x81a5 : type === 0x1405 ? 0x81a6 : 0x8cac;
    if (format === 0x84f9) return 0x88f0;
    if (type === 0x1406 || type === 0x8d61)
      return (
        { 0x1908: [0x8814, 0x881a], 0x1907: [0x8815, 0x881b] }[format]?.[type === 0x1406 ? 0 : 1] ??
        internal
      );
    return internal;
  },
  lgTransformFeedbackVaryings__deps: ["$GL"],
  lgTransformFeedbackVaryings: (program, mode, size, names) => {
    const list = [];
    for (let at = names; at < names + size - 1; at += lengthBytesUTF8(list.at(-1)) + 1)
      list.push(UTF8ToString(at));
    GLctx.transformFeedbackVaryings(GL.programs[program], list, mode);
  },
  lgGetString__deps: ["glGetString", "$stringToUTF8"],
  lgGetString: (name, size, out) => {
    stringToUTF8(UTF8ToString(_glGetString(name)), out, size);
  },
  lgGetStringi__deps: ["glGetStringi", "$stringToUTF8"],
  lgGetStringi: (name, index, size, out) => {
    stringToUTF8(UTF8ToString(_glGetStringi(name, index)), out, size);
  },
  // What guest/gles.c adds.
  $webglGetExtensions: () => {
    const names = getEmscriptenSupportedExtensions(GLctx);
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
    ];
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
  glBindFramebuffer__deps: ["$lg"],
  glBindFramebuffer: (target, name) =>
    GLctx.bindFramebuffer(
      target,
      name ? GL.framebuffers[name] : (lg.client.surface?.framebuffer ?? null),
    ),
  glBindVertexArray__deps: ["$lg"],
  glBindVertexArray: (name) => GLctx.bindVertexArray(name ? GL.vaos[name] : lg.client.vao),
  glDeleteVertexArrays__deps: ["$lg"],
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
  glDeleteFramebuffers__deps: ["$lg"],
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
  glDrawBuffers__deps: ["$lg"],
  glDrawBuffers: (n, names) =>
    GLctx.drawBuffers(
      Array.from(HEAP32.subarray(names >> 2, (names >> 2) + n), (name) =>
        name === 0x0405 ? 0x8ce0 : name,
      ),
    ),
  glReadBuffer: (name) => GLctx.readBuffer(name === 0x0405 ? 0x8ce0 : name),
  $lg_attachments: (n, names) =>
    Array.from(
      HEAP32.subarray(names >> 2, (names >> 2) + n),
      (name) => ({ 0x1800: 0x8ce0, 0x1801: 0x8d00, 0x1802: 0x8d20 })[name] ?? name,
    ),
  glInvalidateFramebuffer__deps: ["$lg_attachments"],
  glInvalidateFramebuffer: (target, n, names) =>
    GLctx.invalidateFramebuffer(target, lg_attachments(n, names)),

  // An EGL surface: a texture, so that other clients can use it, plus depth.
  lgSurface__deps: ["$lg"],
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
  lgDestroySurface__deps: ["$lg"],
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
  lgMakeCurrent__deps: ["$lg"],
  lgMakeCurrent: (id) => {
    lg.client.surface = lg.client.surfaces.get(id) ?? null;
    lg.rebind();
  },
  lgSwap__deps: ["$lg"],
  lgSwap: (id, target) => {
    const surface = lg.client.surfaces.get(id);
    if (!surface) return;
    const { framebuffer, width, height } = surface;
    if (target) lg.blit(framebuffer, lg.resource(target).framebuffer, width, height, true);
    else lg.show(framebuffer, width, height, false);
    lg.rebind();
  },

  // The bound texture's name becomes the resource's texture.
  lgImageTexture__deps: ["$lg"],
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
  lgImageRenderbuffer__deps: ["$lg"],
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
