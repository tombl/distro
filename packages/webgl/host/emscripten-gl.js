// SPDX-License-Identifier: MIT
// Copyright 2010 The Emscripten Authors
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
//
// Generated from Emscripten 6.0.9-git by update-gl.mjs. Do not edit.

/** `_malloc` allocates in the heap that use() chose last. */
export default function emscripten_gl(_malloc, get_extensions) {
  const Module = {},
    err = console.error.bind(console);
  const abort = (what) => {
    throw new Error(what);
  };
  let HEAP8, HEAPU8, HEAP16, HEAPU16, HEAP32, HEAPU32, HEAPF32;
  const use = (buffer) => {
    HEAP8 = new Int8Array(buffer);
    HEAPU8 = new Uint8Array(buffer);
    HEAP16 = new Int16Array(buffer);
    HEAPU16 = new Uint16Array(buffer);
    HEAP32 = new Int32Array(buffer);
    HEAPU32 = new Uint32Array(buffer);
    HEAPF32 = new Float32Array(buffer);
  };

  var GLctx;

  var webgl_enable_WEBGL_draw_instanced_base_vertex_base_instance = (ctx) =>
    // Closure is expected to be allowed to minify the '.dibvbi' property, so not accessing it quoted.
    !!(ctx.dibvbi = ctx.getExtension("WEBGL_draw_instanced_base_vertex_base_instance"));

  var webgl_enable_WEBGL_multi_draw_instanced_base_vertex_base_instance = (ctx) => {
    // Closure is expected to be allowed to minify the '.mdibvbi' property, so not accessing it quoted.
    return !!(ctx.mdibvbi = ctx.getExtension(
      "WEBGL_multi_draw_instanced_base_vertex_base_instance",
    ));
  };

  var webgl_enable_EXT_polygon_offset_clamp = (ctx) =>
    !!(ctx.extPolygonOffsetClamp = ctx.getExtension("EXT_polygon_offset_clamp"));

  var webgl_enable_EXT_clip_control = (ctx) =>
    !!(ctx.extClipControl = ctx.getExtension("EXT_clip_control"));

  var webgl_enable_WEBGL_polygon_mode = (ctx) =>
    !!(ctx.webglPolygonMode = ctx.getExtension("WEBGL_polygon_mode"));

  var webgl_enable_WEBGL_multi_draw = (ctx) =>
    // Closure is expected to be allowed to minify the '.multiDrawWebgl' property, so not accessing it quoted.
    !!(ctx.multiDrawWebgl = ctx.getExtension("WEBGL_multi_draw"));

  var getEmscriptenSupportedExtensions = (ctx) => {
    // Restrict the list of advertised extensions to those that we actually
    // support.
    var supportedExtensions = [
      // WebGL 2 extensions
      "EXT_color_buffer_float",
      "EXT_conservative_depth",
      "EXT_disjoint_timer_query_webgl2",
      "EXT_texture_norm16",
      "NV_shader_noperspective_interpolation",
      "WEBGL_clip_cull_distance",
      // WebGL 1 and WebGL 2 extensions
      "EXT_clip_control",
      "EXT_color_buffer_half_float",
      "EXT_depth_clamp",
      "EXT_float_blend",
      "EXT_polygon_offset_clamp",
      "EXT_texture_compression_bptc",
      "EXT_texture_compression_rgtc",
      "EXT_texture_filter_anisotropic",
      "KHR_parallel_shader_compile",
      "OES_texture_float_linear",
      "WEBGL_blend_func_extended",
      "WEBGL_compressed_texture_astc",
      "WEBGL_compressed_texture_etc",
      "WEBGL_compressed_texture_etc1",
      "WEBGL_compressed_texture_s3tc",
      "WEBGL_compressed_texture_s3tc_srgb",
      "WEBGL_debug_renderer_info",
      "WEBGL_debug_shaders",
      "WEBGL_lose_context",
      "WEBGL_multi_draw",
      "WEBGL_polygon_mode",
    ];
    // .getSupportedExtensions() can return null if context is lost, so coerce to empty array.
    return ctx.getSupportedExtensions()?.filter((ext) => supportedExtensions.includes(ext)) ?? [];
  };

  var UTF8Decoder = globalThis.TextDecoder && new TextDecoder();

  var findStringEnd = (heapOrArray, idx, maxBytesToRead, ignoreNul) => {
    var maxIdx = idx + maxBytesToRead;
    if (ignoreNul) return maxIdx;
    // TextDecoder needs to know the byte length in advance, it doesn't stop on
    // null terminator by itself.
    // As a tiny code save trick, compare idx against maxIdx using a negation,
    // so that maxBytesToRead=undefined/NaN means Infinity.
    while (heapOrArray[idx] && !(idx >= maxIdx)) ++idx;
    return idx;
  };

  var UTF8ArrayToString = (heapOrArray, idx = 0, maxBytesToRead, ignoreNul) => {
    var endPtr = findStringEnd(heapOrArray, idx, maxBytesToRead, ignoreNul);

    // When using conditional TextDecoder, skip it for short strings as the overhead of the native call is not worth it.
    if (endPtr - idx > 16 && heapOrArray.buffer && UTF8Decoder) {
      return UTF8Decoder.decode(heapOrArray.subarray(idx, endPtr));
    }
    var str = "";
    while (idx < endPtr) {
      // For UTF8 byte structure, see:
      // http://en.wikipedia.org/wiki/UTF-8#Description
      // https://www.ietf.org/rfc/rfc2279.txt
      // https://tools.ietf.org/html/rfc3629
      var u0 = heapOrArray[idx++];
      if (!(u0 & 0x80)) {
        str += String.fromCharCode(u0);
        continue;
      }
      var u1 = heapOrArray[idx++] & 63;
      if ((u0 & 0xe0) == 0xc0) {
        str += String.fromCharCode(((u0 & 31) << 6) | u1);
        continue;
      }
      var u2 = heapOrArray[idx++] & 63;
      if ((u0 & 0xf0) == 0xe0) {
        u0 = ((u0 & 15) << 12) | (u1 << 6) | u2;
      } else {
        u0 = ((u0 & 7) << 18) | (u1 << 12) | (u2 << 6) | (heapOrArray[idx++] & 63);
      }

      if (u0 < 0x10000) {
        str += String.fromCharCode(u0);
      } else {
        var ch = u0 - 0x10000;
        str += String.fromCharCode(0xd800 | (ch >> 10), 0xdc00 | (ch & 0x3ff));
      }
    }
    return str;
  };

  var UTF8ToString = (ptr, maxBytesToRead, ignoreNul) => {
    return ptr ? UTF8ArrayToString(HEAPU8, ptr, maxBytesToRead, ignoreNul) : "";
  };

  var GL = {
    counter: 1,
    buffers: [],
    programs: [],
    framebuffers: [],
    renderbuffers: [],
    textures: [],
    shaders: [],
    vaos: [],
    contexts: [],
    offscreenCanvases: {},
    queries: [],
    samplers: [],
    transformFeedbacks: [],
    syncs: [],
    stringCache: {},
    stringiCache: {},
    unpackAlignment: 4,
    unpackRowLength: 0,
    recordError: (errorCode) => {
      if (!GL.lastError) {
        GL.lastError = errorCode;
      }
    },
    getNewId: (table) => {
      var ret = GL.counter++;
      for (var i = table.length; i < ret; i++) {
        table[i] = null;
      }
      return ret;
    },
    genObject: (n, buffers, createFunction, objectTable) => {
      for (var i = 0; i < n; i++) {
        var buffer = GLctx[createFunction]();
        var id = buffer && GL.getNewId(objectTable);
        if (buffer) {
          buffer.name = id;
          objectTable[id] = buffer;
        } else {
          GL.recordError(0x502 /* GL_INVALID_OPERATION */);
        }
        HEAP32[(buffers + i * 4) >> 2] = id;
      }
    },
    getSource: (shader, count, string, length) => {
      var source = "";
      for (var i = 0; i < count; ++i) {
        var len = length ? HEAPU32[(length + i * 4) >> 2] : undefined;
        source += UTF8ToString(HEAPU32[(string + i * 4) >> 2], len);
      }
      return source;
    },
    createContext: (/** @type {HTMLCanvasElement} */ canvas, webGLContextAttributes) => {
      // BUG: Workaround Safari WebGL issue: After successfully acquiring WebGL
      // context on a canvas, calling .getContext() will always return that
      // context independent of which 'webgl' or 'webgl2'
      // context version was passed. See:
      //   https://webkit.org/b/222758
      // and:
      //   https://github.com/emscripten-core/emscripten/issues/13295.
      // TODO: Once the bug is fixed and shipped in Safari, adjust the Safari
      // version field in above check.
      if (!canvas.getContextSafariWebGL2Fixed) {
        canvas.getContextSafariWebGL2Fixed = canvas.getContext;
        /** @type {function(this:HTMLCanvasElement, string, (Object|null)=): (Object|null)} */
        function fixedGetContext(ver, attrs) {
          var gl = canvas.getContextSafariWebGL2Fixed(ver, attrs);
          return (ver == "webgl") == gl instanceof WebGLRenderingContext ? gl : null;
        }
        canvas.getContext = fixedGetContext;
      }

      var ctx = canvas.getContext("webgl2", webGLContextAttributes);

      if (!ctx) return 0;

      var handle = GL.registerContext(ctx, webGLContextAttributes);

      return handle;
    },
    registerContext: (ctx, webGLContextAttributes) => {
      // without pthreads a context is just an integer ID
      var handle = GL.getNewId(GL.contexts);

      var context = {
        handle,
        attributes: webGLContextAttributes,
        version: webGLContextAttributes.majorVersion,
        GLctx: ctx,
      };

      // Store the created context object so that we can access the context
      // given a canvas without having to pass the parameters again.
      if (ctx.canvas) ctx.canvas.GLctxObject = context;
      GL.contexts[handle] = context;
      if (
        typeof webGLContextAttributes.enableExtensionsByDefault == "undefined" ||
        webGLContextAttributes.enableExtensionsByDefault
      ) {
        GL.initExtensions(context);
      }

      return handle;
    },
    makeContextCurrent: (contextHandle) => {
      // Active Emscripten GL layer context object.
      GL.currentContext = GL.contexts[contextHandle];
      // Active WebGL context object.
      Module["ctx"] = GLctx = GL.currentContext?.GLctx;
      return !(contextHandle && !GLctx);
    },
    getContext: (contextHandle) => {
      return GL.contexts[contextHandle];
    },
    deleteContext: (contextHandle) => {
      if (GL.currentContext === GL.contexts[contextHandle]) {
        GL.currentContext = null;
      }
      if (typeof JSEvents == "object") {
        // Release all JS event handlers on the DOM element that the GL context is
        // associated with since the context is now deleted.
        JSEvents.removeAllHandlersOnTarget(GL.contexts[contextHandle].GLctx.canvas);
      }
      // Make sure the canvas object no longer refers to the context object so
      // there are no GC surprises.
      if (GL.contexts[contextHandle]?.GLctx.canvas) {
        GL.contexts[contextHandle].GLctx.canvas.GLctxObject = undefined;
      }
      GL.contexts[contextHandle] = null;
    },
    initExtensions: (context) => {
      // If this function is called without a specific context object, init the
      // extensions of the currently active context.
      context ||= GL.currentContext;

      if (context.initExtensionsDone) return;
      context.initExtensionsDone = true;

      var GLctx = context.GLctx;

      // Detect the presence of a few extensions manually, since the GL interop
      // layer itself will need to know if they exist.

      // Extensions that are available in both WebGL 1 and WebGL 2
      webgl_enable_WEBGL_multi_draw(GLctx);
      webgl_enable_EXT_polygon_offset_clamp(GLctx);
      webgl_enable_EXT_clip_control(GLctx);
      webgl_enable_WEBGL_polygon_mode(GLctx);
      // Extensions that are available from WebGL >= 2 (no-op if called on a WebGL 1 context active)
      webgl_enable_WEBGL_draw_instanced_base_vertex_base_instance(GLctx);
      webgl_enable_WEBGL_multi_draw_instanced_base_vertex_base_instance(GLctx);

      // On WebGL 2, EXT_disjoint_timer_query is replaced with an alternative
      // that's based on core APIs, and exposes only the queryCounterEXT()
      // entrypoint.
      if (context.version >= 2) {
        GLctx.disjointTimerQueryExt = GLctx.getExtension("EXT_disjoint_timer_query_webgl2");
      }

      // However, Firefox exposes the WebGL 1 version on WebGL 2 as well and
      // thus we look for the WebGL 1 version again if the WebGL 2 version
      // isn't present. https://bugzil.la/1328882
      if (context.version < 2 || !GLctx.disjointTimerQueryExt) {
        GLctx.disjointTimerQueryExt = GLctx.getExtension("EXT_disjoint_timer_query");
      }

      for (var ext of getEmscriptenSupportedExtensions(GLctx)) {
        // WEBGL_lose_context, WEBGL_debug_renderer_info and WEBGL_debug_shaders
        // are not enabled by default.
        if (!ext.includes("lose_context") && !ext.includes("debug")) {
          // Call .getExtension() to enable that extension permanently.
          GLctx.getExtension(ext);
        }
      }
    },
  };

  var stringToUTF8Array = (str, heap, outIdx, maxBytesToWrite) => {
    // Parameter maxBytesToWrite is not optional. Negative values, 0, null,
    // undefined and false each don't write out any bytes.
    if (!(maxBytesToWrite > 0)) return 0;

    var startIdx = outIdx;
    var endIdx = outIdx + maxBytesToWrite - 1; // -1 for string null terminator.
    for (var i = 0; i < str.length; ++i) {
      // For UTF8 byte structure, see http://en.wikipedia.org/wiki/UTF-8#Description
      // and https://www.ietf.org/rfc/rfc2279.txt
      // and https://tools.ietf.org/html/rfc3629
      var u = str.codePointAt(i);
      if (u <= 0x7f) {
        if (outIdx >= endIdx) break;
        heap[outIdx++] = u;
      } else if (u <= 0x7ff) {
        if (outIdx + 1 >= endIdx) break;
        heap[outIdx++] = 0xc0 | (u >> 6);
        heap[outIdx++] = 0x80 | (u & 63);
      } else if (u <= 0xffff) {
        if (outIdx + 2 >= endIdx) break;
        heap[outIdx++] = 0xe0 | (u >> 12);
        heap[outIdx++] = 0x80 | ((u >> 6) & 63);
        heap[outIdx++] = 0x80 | (u & 63);
      } else {
        if (outIdx + 3 >= endIdx) break;
        heap[outIdx++] = 0xf0 | (u >> 18);
        heap[outIdx++] = 0x80 | ((u >> 12) & 63);
        heap[outIdx++] = 0x80 | ((u >> 6) & 63);
        heap[outIdx++] = 0x80 | (u & 63);
        // Gotcha: if codePoint is over 0xFFFF, it is represented as a surrogate pair in UTF-16.
        // We need to manually skip over the second code unit for correct iteration.
        i++;
      }
    }
    // Null-terminate the pointer to the buffer.
    heap[outIdx] = 0;
    return outIdx - startIdx;
  };

  var stringToUTF8 = (str, outPtr, maxBytesToWrite) => {
    return stringToUTF8Array(str, HEAPU8, outPtr, maxBytesToWrite);
  };

  var lengthBytesUTF8 = (str) => {
    var len = 0;
    for (var i = 0; i < str.length; ++i) {
      // Gotcha: charCodeAt returns a 16-bit word that is a UTF-16 encoded code
      // unit, not a Unicode code point of the character! So decode
      // UTF16->UTF32->UTF8.
      // See http://unicode.org/faq/utf_bom.html#utf16-3
      var c = str.charCodeAt(i); // possibly a lead surrogate
      if (c <= 0x7f) {
        len++;
      } else if (c <= 0x7ff) {
        len += 2;
      } else if (c >= 0xd800 && c <= 0xdfff) {
        len += 4;
        ++i;
      } else {
        len += 3;
      }
    }
    return len;
  };

  var _emscripten_glActiveTexture = (x0) => GLctx.activeTexture(x0);

  var _glActiveTexture = _emscripten_glActiveTexture;

  var _emscripten_glAttachShader = (program, shader) => {
    GLctx.attachShader(GL.programs[program], GL.shaders[shader]);
  };

  var _glAttachShader = _emscripten_glAttachShader;

  var _emscripten_glBeginQuery = (target, id) => {
    GLctx.beginQuery(target, GL.queries[id]);
  };

  var _glBeginQuery = _emscripten_glBeginQuery;

  var _emscripten_glBeginTransformFeedback = (x0) => GLctx.beginTransformFeedback(x0);

  var _glBeginTransformFeedback = _emscripten_glBeginTransformFeedback;

  var _emscripten_glBindAttribLocation = (program, index, name) => {
    GLctx.bindAttribLocation(GL.programs[program], index, UTF8ToString(name));
  };

  var _glBindAttribLocation = _emscripten_glBindAttribLocation;

  var _emscripten_glBindBuffer = (target, buffer) => {
    if (target == 0x88eb /*GL_PIXEL_PACK_BUFFER*/) {
      // In WebGL 2 glReadPixels entry point, we need to use a different WebGL 2
      // API function call when a buffer is bound to
      // GL_PIXEL_PACK_BUFFER_BINDING point, so must keep track whether that
      // binding point is non-null to know what is the proper API function to
      // call.
      GLctx.currentPixelPackBufferBinding = buffer;
    } else if (target == 0x88ec /*GL_PIXEL_UNPACK_BUFFER*/) {
      // In WebGL 2 gl(Compressed)Tex(Sub)Image[23]D entry points, we need to
      // use a different WebGL 2 API function call when a buffer is bound to
      // GL_PIXEL_UNPACK_BUFFER_BINDING point, so must keep track whether that
      // binding point is non-null to know what is the proper API function to
      // call.
      GLctx.currentPixelUnpackBufferBinding = buffer;
    }
    GLctx.bindBuffer(target, GL.buffers[buffer]);
  };

  var _glBindBuffer = _emscripten_glBindBuffer;

  var _emscripten_glBindBufferBase = (target, index, buffer) => {
    GLctx.bindBufferBase(target, index, GL.buffers[buffer]);
  };

  var _glBindBufferBase = _emscripten_glBindBufferBase;

  var _emscripten_glBindBufferRange = (target, index, buffer, offset, ptrsize) => {
    GLctx.bindBufferRange(target, index, GL.buffers[buffer], offset, ptrsize);
  };

  var _glBindBufferRange = _emscripten_glBindBufferRange;

  var _emscripten_glBindRenderbuffer = (target, renderbuffer) => {
    GLctx.bindRenderbuffer(target, GL.renderbuffers[renderbuffer]);
  };

  var _glBindRenderbuffer = _emscripten_glBindRenderbuffer;

  var _emscripten_glBindSampler = (unit, sampler) => {
    GLctx.bindSampler(unit, GL.samplers[sampler]);
  };

  var _glBindSampler = _emscripten_glBindSampler;

  var _emscripten_glBindTexture = (target, texture) => {
    GLctx.bindTexture(target, GL.textures[texture]);
  };

  var _glBindTexture = _emscripten_glBindTexture;

  var _emscripten_glBindTransformFeedback = (target, id) => {
    GLctx.bindTransformFeedback(target, GL.transformFeedbacks[id]);
  };

  var _glBindTransformFeedback = _emscripten_glBindTransformFeedback;

  var _emscripten_glBlendColor = (x0, x1, x2, x3) => GLctx.blendColor(x0, x1, x2, x3);

  var _glBlendColor = _emscripten_glBlendColor;

  var _emscripten_glBlendEquation = (x0) => GLctx.blendEquation(x0);

  var _glBlendEquation = _emscripten_glBlendEquation;

  var _emscripten_glBlendEquationSeparate = (x0, x1) => GLctx.blendEquationSeparate(x0, x1);

  var _glBlendEquationSeparate = _emscripten_glBlendEquationSeparate;

  var _emscripten_glBlendFunc = (x0, x1) => GLctx.blendFunc(x0, x1);

  var _glBlendFunc = _emscripten_glBlendFunc;

  var _emscripten_glBlendFuncSeparate = (x0, x1, x2, x3) => GLctx.blendFuncSeparate(x0, x1, x2, x3);

  var _glBlendFuncSeparate = _emscripten_glBlendFuncSeparate;

  var _emscripten_glBlitFramebuffer = (x0, x1, x2, x3, x4, x5, x6, x7, x8, x9) =>
    GLctx.blitFramebuffer(x0, x1, x2, x3, x4, x5, x6, x7, x8, x9);

  var _glBlitFramebuffer = _emscripten_glBlitFramebuffer;

  var _emscripten_glBufferData = (target, size, data, usage) => {
    // N.b. here first form specifies a heap subarray, second form an integer
    // size, so the ?: code here is polymorphic. It is advised to avoid
    // randomly mixing both uses in calling code, to avoid any potential JS
    // engine JIT issues.
    GLctx.bufferData(target, data ? HEAPU8.subarray(data, data + size) : size, usage);
  };

  var _glBufferData = _emscripten_glBufferData;

  var webglBufferSubData = (target, offset, size, data, src = HEAPU8) => {
    GLctx.bufferSubData(target, offset, src.subarray(data, data + size));
  };

  var _emscripten_glBufferSubData = (target, offset, size, data) =>
    webglBufferSubData(target, offset, size, data);

  var _glBufferSubData = _emscripten_glBufferSubData;

  var _emscripten_glCheckFramebufferStatus = (x0) => GLctx.checkFramebufferStatus(x0);

  var _glCheckFramebufferStatus = _emscripten_glCheckFramebufferStatus;

  var _emscripten_glClear = (x0) => GLctx.clear(x0);

  var _glClear = _emscripten_glClear;

  var _emscripten_glClearBufferfi = (x0, x1, x2, x3) => GLctx.clearBufferfi(x0, x1, x2, x3);

  var _glClearBufferfi = _emscripten_glClearBufferfi;

  var _emscripten_glClearBufferfv = (buffer, drawbuffer, value) => {
    GLctx.clearBufferfv(buffer, drawbuffer, HEAPF32, value >> 2);
  };

  var _glClearBufferfv = _emscripten_glClearBufferfv;

  var _emscripten_glClearBufferiv = (buffer, drawbuffer, value) => {
    GLctx.clearBufferiv(buffer, drawbuffer, HEAP32, value >> 2);
  };

  var _glClearBufferiv = _emscripten_glClearBufferiv;

  var _emscripten_glClearBufferuiv = (buffer, drawbuffer, value) => {
    GLctx.clearBufferuiv(buffer, drawbuffer, HEAPU32, value >> 2);
  };

  var _glClearBufferuiv = _emscripten_glClearBufferuiv;

  var _emscripten_glClearColor = (x0, x1, x2, x3) => GLctx.clearColor(x0, x1, x2, x3);

  var _glClearColor = _emscripten_glClearColor;

  var _emscripten_glClearDepthf = (x0) => GLctx.clearDepth(x0);

  var _glClearDepthf = _emscripten_glClearDepthf;

  var _emscripten_glClearStencil = (x0) => GLctx.clearStencil(x0);

  var _glClearStencil = _emscripten_glClearStencil;

  var _emscripten_glClientWaitSync = (sync, flags, timeout) => {
    // WebGL2 vs GLES3 differences: in GLES3, the timeout parameter is a uint64, where 0xFFFFFFFFFFFFFFFFULL means GL_TIMEOUT_IGNORED.
    // In JS, there's no 64-bit value types, so instead timeout is taken to be signed, and GL_TIMEOUT_IGNORED is given value -1.
    // Inherently the value accepted in the timeout is lossy, and can't take in arbitrary u64 bit pattern (but most likely doesn't matter)
    // See https://www.khronos.org/registry/webgl/specs/latest/2.0/#5.15
    timeout = Number(timeout);
    return GLctx.clientWaitSync(GL.syncs[sync], flags, timeout);
  };

  var _glClientWaitSync = _emscripten_glClientWaitSync;

  var _emscripten_glColorMask = (red, green, blue, alpha) => {
    GLctx.colorMask(!!red, !!green, !!blue, !!alpha);
  };

  var _glColorMask = _emscripten_glColorMask;

  var _emscripten_glCompressedTexImage2D = (
    target,
    level,
    internalFormat,
    width,
    height,
    border,
    imageSize,
    data,
  ) => {
    // `data` may be null here, which means "allocate uninitialized space but
    // don't upload" in GLES parlance, but `compressedTexImage2D` requires the
    // final data parameter, so we simply pass a heap view starting at zero
    // effectively uploading whatever happens to be near address zero.  See
    // https://github.com/emscripten-core/emscripten/issues/19300.
    if (true) {
      if (GLctx.currentPixelUnpackBufferBinding || !imageSize) {
        GLctx.compressedTexImage2D(
          target,
          level,
          internalFormat,
          width,
          height,
          border,
          imageSize,
          data,
        );
        return;
      }
    }
    GLctx.compressedTexImage2D(
      target,
      level,
      internalFormat,
      width,
      height,
      border,
      HEAPU8.subarray(data, data + imageSize),
    );
  };

  var _glCompressedTexImage2D = _emscripten_glCompressedTexImage2D;

  var _emscripten_glCompressedTexImage3D = (
    target,
    level,
    internalFormat,
    width,
    height,
    depth,
    border,
    imageSize,
    data,
  ) => {
    if (GLctx.currentPixelUnpackBufferBinding) {
      GLctx.compressedTexImage3D(
        target,
        level,
        internalFormat,
        width,
        height,
        depth,
        border,
        imageSize,
        data,
      );
    } else {
      GLctx.compressedTexImage3D(
        target,
        level,
        internalFormat,
        width,
        height,
        depth,
        border,
        HEAPU8,
        data,
        imageSize,
      );
    }
  };

  var _glCompressedTexImage3D = _emscripten_glCompressedTexImage3D;

  var _emscripten_glCompressedTexSubImage2D = (
    target,
    level,
    xoffset,
    yoffset,
    width,
    height,
    format,
    imageSize,
    data,
  ) => {
    if (true) {
      if (GLctx.currentPixelUnpackBufferBinding || !imageSize) {
        GLctx.compressedTexSubImage2D(
          target,
          level,
          xoffset,
          yoffset,
          width,
          height,
          format,
          imageSize,
          data,
        );
        return;
      }
    }
    GLctx.compressedTexSubImage2D(
      target,
      level,
      xoffset,
      yoffset,
      width,
      height,
      format,
      HEAPU8.subarray(data, data + imageSize),
    );
  };

  var _glCompressedTexSubImage2D = _emscripten_glCompressedTexSubImage2D;

  var _emscripten_glCompressedTexSubImage3D = (
    target,
    level,
    xoffset,
    yoffset,
    zoffset,
    width,
    height,
    depth,
    format,
    imageSize,
    data,
  ) => {
    if (GLctx.currentPixelUnpackBufferBinding) {
      GLctx.compressedTexSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        imageSize,
        data,
      );
    } else {
      GLctx.compressedTexSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        HEAPU8,
        data,
        imageSize,
      );
    }
  };

  var _glCompressedTexSubImage3D = _emscripten_glCompressedTexSubImage3D;

  var _emscripten_glCopyBufferSubData = (x0, x1, x2, x3, x4) =>
    GLctx.copyBufferSubData(x0, x1, x2, x3, x4);

  var _glCopyBufferSubData = _emscripten_glCopyBufferSubData;

  var _emscripten_glCopyTexImage2D = (x0, x1, x2, x3, x4, x5, x6, x7) =>
    GLctx.copyTexImage2D(x0, x1, x2, x3, x4, x5, x6, x7);

  var _glCopyTexImage2D = _emscripten_glCopyTexImage2D;

  var _emscripten_glCopyTexSubImage2D = (x0, x1, x2, x3, x4, x5, x6, x7) =>
    GLctx.copyTexSubImage2D(x0, x1, x2, x3, x4, x5, x6, x7);

  var _glCopyTexSubImage2D = _emscripten_glCopyTexSubImage2D;

  var _emscripten_glCopyTexSubImage3D = (x0, x1, x2, x3, x4, x5, x6, x7, x8) =>
    GLctx.copyTexSubImage3D(x0, x1, x2, x3, x4, x5, x6, x7, x8);

  var _glCopyTexSubImage3D = _emscripten_glCopyTexSubImage3D;

  var _emscripten_glCullFace = (x0) => GLctx.cullFace(x0);

  var _glCullFace = _emscripten_glCullFace;

  var _emscripten_glDeleteBuffers = (n, buffers) => {
    for (var i = 0; i < n; i++) {
      var id = HEAP32[(buffers + i * 4) >> 2];
      var buffer = GL.buffers[id];

      // From spec: "glDeleteBuffers silently ignores 0's and names that do not
      // correspond to existing buffer objects."
      if (!buffer) continue;

      GLctx.deleteBuffer(buffer);
      buffer.name = 0;
      GL.buffers[id] = null;

      if (id == GLctx.currentPixelPackBufferBinding) GLctx.currentPixelPackBufferBinding = 0;
      if (id == GLctx.currentPixelUnpackBufferBinding) GLctx.currentPixelUnpackBufferBinding = 0;
    }
  };

  var _glDeleteBuffers = _emscripten_glDeleteBuffers;

  var _emscripten_glDeleteProgram = (id) => {
    if (!id) return;
    var program = GL.programs[id];
    if (!program) {
      // glDeleteProgram actually signals an error when deleting a nonexisting
      // object, unlike some other GL delete functions.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    GLctx.deleteProgram(program);
    program.name = 0;
    GL.programs[id] = null;
  };

  var _glDeleteProgram = _emscripten_glDeleteProgram;

  var _emscripten_glDeleteQueries = (n, ids) => {
    for (var i = 0; i < n; i++) {
      var id = HEAP32[(ids + i * 4) >> 2];
      var query = GL.queries[id];
      if (!query) continue; // GL spec: "unused names in ids are ignored, as is the name zero."
      GLctx.deleteQuery(query);
      GL.queries[id] = null;
    }
  };

  var _glDeleteQueries = _emscripten_glDeleteQueries;

  var _emscripten_glDeleteSamplers = (n, samplers) => {
    for (var i = 0; i < n; i++) {
      var id = HEAP32[(samplers + i * 4) >> 2];
      var sampler = GL.samplers[id];
      if (!sampler) continue;
      GLctx.deleteSampler(sampler);
      sampler.name = 0;
      GL.samplers[id] = null;
    }
  };

  var _glDeleteSamplers = _emscripten_glDeleteSamplers;

  var _emscripten_glDeleteShader = (id) => {
    if (!id) return;
    var shader = GL.shaders[id];
    if (!shader) {
      // glDeleteShader actually signals an error when deleting a nonexisting
      // object, unlike some other GL delete functions.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    GLctx.deleteShader(shader);
    GL.shaders[id] = null;
  };

  var _glDeleteShader = _emscripten_glDeleteShader;

  var _emscripten_glDeleteSync = (id) => {
    if (!id) return;
    var sync = GL.syncs[id];
    if (!sync) {
      // glDeleteSync signals an error when deleting a nonexisting object, unlike some other GL delete functions.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    GLctx.deleteSync(sync);
    sync.name = 0;
    GL.syncs[id] = null;
  };

  var _glDeleteSync = _emscripten_glDeleteSync;

  var _emscripten_glDeleteTransformFeedbacks = (n, ids) => {
    for (var i = 0; i < n; i++) {
      var id = HEAP32[(ids + i * 4) >> 2];
      var transformFeedback = GL.transformFeedbacks[id];
      if (!transformFeedback) continue; // GL spec: "unused names in ids are ignored, as is the name zero."
      GLctx.deleteTransformFeedback(transformFeedback);
      transformFeedback.name = 0;
      GL.transformFeedbacks[id] = null;
    }
  };

  var _glDeleteTransformFeedbacks = _emscripten_glDeleteTransformFeedbacks;

  var _emscripten_glDepthFunc = (x0) => GLctx.depthFunc(x0);

  var _glDepthFunc = _emscripten_glDepthFunc;

  var _emscripten_glDepthMask = (flag) => {
    GLctx.depthMask(!!flag);
  };

  var _glDepthMask = _emscripten_glDepthMask;

  var _emscripten_glDepthRangef = (x0, x1) => GLctx.depthRange(x0, x1);

  var _glDepthRangef = _emscripten_glDepthRangef;

  var _emscripten_glDetachShader = (program, shader) => {
    GLctx.detachShader(GL.programs[program], GL.shaders[shader]);
  };

  var _glDetachShader = _emscripten_glDetachShader;

  var _emscripten_glDisable = (x0) => GLctx.disable(x0);

  var _glDisable = _emscripten_glDisable;

  var _emscripten_glDisableVertexAttribArray = (index) => {
    GLctx.disableVertexAttribArray(index);
  };

  var _glDisableVertexAttribArray = _emscripten_glDisableVertexAttribArray;

  var _emscripten_glDrawArrays = (mode, first, count) => {
    GLctx.drawArrays(mode, first, count);
  };

  var _glDrawArrays = _emscripten_glDrawArrays;

  var _emscripten_glDrawArraysInstanced = (mode, first, count, primcount) => {
    GLctx.drawArraysInstanced(mode, first, count, primcount);
  };

  var _glDrawArraysInstanced = _emscripten_glDrawArraysInstanced;

  var _emscripten_glDrawElements = (mode, count, type, indices) => {
    GLctx.drawElements(mode, count, type, indices);
  };

  var _glDrawElements = _emscripten_glDrawElements;

  var _emscripten_glDrawElementsInstanced = (mode, count, type, indices, primcount) => {
    GLctx.drawElementsInstanced(mode, count, type, indices, primcount);
  };

  var _glDrawElementsInstanced = _emscripten_glDrawElementsInstanced;

  var _emscripten_glDrawRangeElements = (mode, start, end, count, type, indices) => {
    // TODO: This should be a trivial pass-through function registered at the bottom of this page as
    // glFuncs[6][1] += ' drawRangeElements';
    // but due to https://bugzil.la/1202427,
    // we work around by ignoring the range.
    _glDrawElements(mode, count, type, indices);
  };

  var _glDrawRangeElements = _emscripten_glDrawRangeElements;

  var _emscripten_glEnable = (x0) => GLctx.enable(x0);

  var _glEnable = _emscripten_glEnable;

  var _emscripten_glEnableVertexAttribArray = (index) => {
    GLctx.enableVertexAttribArray(index);
  };

  var _glEnableVertexAttribArray = _emscripten_glEnableVertexAttribArray;

  var _emscripten_glEndQuery = (x0) => GLctx.endQuery(x0);

  var _glEndQuery = _emscripten_glEndQuery;

  var _emscripten_glEndTransformFeedback = () => GLctx.endTransformFeedback();

  var _glEndTransformFeedback = _emscripten_glEndTransformFeedback;

  var _emscripten_glFinish = () => GLctx.finish();

  var _glFinish = _emscripten_glFinish;

  var _emscripten_glFlush = () => GLctx.flush();

  var _glFlush = _emscripten_glFlush;

  var _emscripten_glFramebufferTexture2D = (target, attachment, textarget, texture, level) => {
    GLctx.framebufferTexture2D(target, attachment, textarget, GL.textures[texture], level);
  };

  var _glFramebufferTexture2D = _emscripten_glFramebufferTexture2D;

  var _emscripten_glFramebufferTextureLayer = (target, attachment, texture, level, layer) => {
    GLctx.framebufferTextureLayer(target, attachment, GL.textures[texture], level, layer);
  };

  var _glFramebufferTextureLayer = _emscripten_glFramebufferTextureLayer;

  var _emscripten_glFrontFace = (x0) => GLctx.frontFace(x0);

  var _glFrontFace = _emscripten_glFrontFace;

  var _emscripten_glGenerateMipmap = (x0) => GLctx.generateMipmap(x0);

  var _glGenerateMipmap = _emscripten_glGenerateMipmap;

  var __glGetActiveAttribOrUniform = (
    funcName,
    program,
    index,
    bufSize,
    length,
    size,
    type,
    name,
  ) => {
    program = GL.programs[program];
    var info = GLctx[funcName](program, index);
    if (info) {
      // If an error occurs, nothing will be written to length, size and type and name.
      var numBytesWrittenExclNull = name && stringToUTF8(info.name, name, bufSize);
      if (length) HEAP32[length >> 2] = numBytesWrittenExclNull;
      if (size) HEAP32[size >> 2] = info.size;
      if (type) HEAP32[type >> 2] = info.type;
    }
  };

  var _emscripten_glGetActiveAttrib = (program, index, bufSize, length, size, type, name) =>
    __glGetActiveAttribOrUniform(
      "getActiveAttrib",
      program,
      index,
      bufSize,
      length,
      size,
      type,
      name,
    );

  var _glGetActiveAttrib = _emscripten_glGetActiveAttrib;

  var _emscripten_glGetActiveUniform = (program, index, bufSize, length, size, type, name) =>
    __glGetActiveAttribOrUniform(
      "getActiveUniform",
      program,
      index,
      bufSize,
      length,
      size,
      type,
      name,
    );

  var _glGetActiveUniform = _emscripten_glGetActiveUniform;

  var _emscripten_glGetActiveUniformBlockName = (
    program,
    uniformBlockIndex,
    bufSize,
    length,
    uniformBlockName,
  ) => {
    program = GL.programs[program];

    var result = GLctx.getActiveUniformBlockName(program, uniformBlockIndex);
    if (!result) return; // If an error occurs, nothing will be written to uniformBlockName or length.
    if (uniformBlockName && bufSize > 0) {
      var numBytesWrittenExclNull = stringToUTF8(result, uniformBlockName, bufSize);
      if (length) HEAP32[length >> 2] = numBytesWrittenExclNull;
    } else {
      if (length) HEAP32[length >> 2] = 0;
    }
  };

  var _glGetActiveUniformBlockName = _emscripten_glGetActiveUniformBlockName;

  var _emscripten_glGetActiveUniformBlockiv = (program, uniformBlockIndex, pname, params) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if params == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    program = GL.programs[program];

    if (pname == 0x8a41 /* GL_UNIFORM_BLOCK_NAME_LENGTH */) {
      var name = GLctx.getActiveUniformBlockName(program, uniformBlockIndex);
      HEAP32[params >> 2] = name.length + 1;
      return;
    }

    var result = GLctx.getActiveUniformBlockParameter(program, uniformBlockIndex, pname);
    if (result === null) return; // If an error occurs, nothing should be written to params.
    if (pname == 0x8a43 /*GL_UNIFORM_BLOCK_ACTIVE_UNIFORM_INDICES*/) {
      for (var i = 0; i < result.length; i++) {
        HEAP32[(params + i * 4) >> 2] = result[i];
      }
    } else {
      HEAP32[params >> 2] = result;
    }
  };

  var _glGetActiveUniformBlockiv = _emscripten_glGetActiveUniformBlockiv;

  var _emscripten_glGetActiveUniformsiv = (
    program,
    uniformCount,
    uniformIndices,
    pname,
    params,
  ) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if params == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    if (uniformCount > 0 && uniformIndices == 0) {
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    program = GL.programs[program];
    var ids = [];
    for (var i = 0; i < uniformCount; i++) {
      ids.push(HEAP32[(uniformIndices + i * 4) >> 2]);
    }

    var result = GLctx.getActiveUniforms(program, ids, pname);
    if (!result) return; // GL spec: If an error is generated, nothing is written out to params.

    var len = result.length;
    for (var i = 0; i < len; i++) {
      HEAP32[(params + i * 4) >> 2] = result[i];
    }
  };

  var _glGetActiveUniformsiv = _emscripten_glGetActiveUniformsiv;

  var _emscripten_glGetAttachedShaders = (program, maxCount, count, shaders) => {
    var result = GLctx.getAttachedShaders(GL.programs[program]);
    var len = result.length;
    if (len > maxCount) {
      len = maxCount;
    }
    HEAP32[count >> 2] = len;
    for (var i = 0; i < len; ++i) {
      var id = GL.shaders.indexOf(result[i]);
      HEAP32[(shaders + i * 4) >> 2] = id;
    }
  };

  var _glGetAttachedShaders = _emscripten_glGetAttachedShaders;

  var _emscripten_glGetAttribLocation = (program, name) =>
    GLctx.getAttribLocation(GL.programs[program], UTF8ToString(name));

  var _glGetAttribLocation = _emscripten_glGetAttribLocation;

  var writeI53ToI64 = (ptr, num) => {
    HEAPU32[ptr >> 2] = num;
    var lower = HEAPU32[ptr >> 2];
    HEAPU32[(ptr + 4) >> 2] = (num - lower) / 4294967296;
  };

  var webglGetExtensions = () => get_extensions();

  var emscriptenWebGLGet = (name_, p, type) => {
    // Guard against user passing a null pointer.
    // Note that GLES2 spec does not say anything about how passing a null
    // pointer should be treated.  Testing on desktop core GL 3, the application
    // crashes on glGetIntegerv to a null pointer, but better to report an error
    // instead of doing anything random.
    if (!p) {
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    var ret = undefined;
    switch (
      name_ // Handle a few trivial GLES values
    ) {
      case 0x8dfa: // GL_SHADER_COMPILER
        ret = 1;
        break;
      case 0x8df8: // GL_SHADER_BINARY_FORMATS
        if (type != 0 && type != 1) {
          GL.recordError(0x500); // GL_INVALID_ENUM
        }
        // Do not write anything to the out pointer, since no binary formats are
        // supported.
        return;
      case 0x87fe: // GL_NUM_PROGRAM_BINARY_FORMATS
      case 0x8df9: // GL_NUM_SHADER_BINARY_FORMATS
        ret = 0;
        break;
      case 0x86a2: // GL_NUM_COMPRESSED_TEXTURE_FORMATS
        // WebGL doesn't have GL_NUM_COMPRESSED_TEXTURE_FORMATS (it's obsolete
        // since GL_COMPRESSED_TEXTURE_FORMATS returns a JS array that can be
        // queried for length), so implement it ourselves to allow C++ GLES2
        // code to get the length.
        var formats = GLctx.getParameter(0x86a3 /*GL_COMPRESSED_TEXTURE_FORMATS*/);
        ret = formats ? formats.length : 0;
        break;

      case 0x821d: // GL_NUM_EXTENSIONS
        if (GL.currentContext.version < 2) {
          // Calling GLES3/WebGL2 function with a GLES2/WebGL1 context
          GL.recordError(0x502 /* GL_INVALID_OPERATION */);
          return;
        }
        ret = webglGetExtensions().length;
        break;
      case 0x821b: // GL_MAJOR_VERSION
      case 0x821c: // GL_MINOR_VERSION
        if (GL.currentContext.version < 2) {
          GL.recordError(0x500); // GL_INVALID_ENUM
          return;
        }
        ret = name_ == 0x821b ? 3 : 0; // return version 3.0
        break;
    }

    if (ret === undefined) {
      var result = GLctx.getParameter(name_);
      switch (typeof result) {
        case "number":
          ret = result;
          break;
        case "boolean":
          ret = result ? 1 : 0;
          break;
        case "string":
          GL.recordError(0x500); // GL_INVALID_ENUM
          return;
        case "object":
          if (result === null) {
            // null is a valid result for some (e.g., which buffer is bound -
            // perhaps nothing is bound), but otherwise can mean an invalid
            // name_, which we need to report as an error
            switch (name_) {
              case 0x8894: // ARRAY_BUFFER_BINDING
              case 0x8b8d: // CURRENT_PROGRAM
              case 0x8895: // ELEMENT_ARRAY_BUFFER_BINDING
              case 0x8ca6: // FRAMEBUFFER_BINDING or DRAW_FRAMEBUFFER_BINDING
              case 0x8ca7: // RENDERBUFFER_BINDING
              case 0x8069: // TEXTURE_BINDING_2D
              case 0x85b5: // WebGL 2 GL_VERTEX_ARRAY_BINDING, or WebGL 1 extension OES_vertex_array_object GL_VERTEX_ARRAY_BINDING_OES
              case 0x8f36: // COPY_READ_BUFFER_BINDING or COPY_READ_BUFFER
              case 0x8f37: // COPY_WRITE_BUFFER_BINDING or COPY_WRITE_BUFFER
              case 0x88ed: // PIXEL_PACK_BUFFER_BINDING
              case 0x88ef: // PIXEL_UNPACK_BUFFER_BINDING
              case 0x8caa: // READ_FRAMEBUFFER_BINDING
              case 0x8919: // SAMPLER_BINDING
              case 0x8c1d: // TEXTURE_BINDING_2D_ARRAY
              case 0x806a: // TEXTURE_BINDING_3D
              case 0x8e25: // TRANSFORM_FEEDBACK_BINDING
              case 0x8c8f: // TRANSFORM_FEEDBACK_BUFFER_BINDING
              case 0x8a28: // UNIFORM_BUFFER_BINDING
              case 0x8514: {
                // TEXTURE_BINDING_CUBE_MAP
                ret = 0;
                break;
              }
              default: {
                GL.recordError(0x500); // GL_INVALID_ENUM
                return;
              }
            }
          } else if (
            result instanceof Float32Array ||
            result instanceof Uint32Array ||
            result instanceof Int32Array ||
            result instanceof Array
          ) {
            for (var i = 0; i < result.length; ++i) {
              switch (type) {
                case 0:
                  HEAP32[(p + i * 4) >> 2] = result[i];
                  break;
                case 2:
                  HEAPF32[(p + i * 4) >> 2] = result[i];
                  break;
                case 4:
                  HEAP8[p + i] = result[i] ? 1 : 0;
                  break;
              }
            }
            return;
          } else {
            try {
              ret = result.name | 0;
            } catch (e) {
              GL.recordError(0x500); // GL_INVALID_ENUM
              err(
                `GL_INVALID_ENUM in glGet${type}v: Unknown object returned from WebGL getParameter(${name_})! (error: ${e})`,
              );
              return;
            }
          }
          break;
        default:
          GL.recordError(0x500); // GL_INVALID_ENUM
          err(
            `GL_INVALID_ENUM in glGet${type}v: Native code calling glGet${type}v(${name_}) and it returns ${result} of type ${typeof result}!`,
          );
          return;
      }
    }

    switch (type) {
      case 1:
        writeI53ToI64(p, ret);
        break;
      case 0:
        HEAP32[p >> 2] = ret;
        break;
      case 2:
        HEAPF32[p >> 2] = ret;
        break;
      case 4:
        HEAP8[p] = ret ? 1 : 0;
        break;
    }
  };

  var _emscripten_glGetBooleanv = (name_, p) => emscriptenWebGLGet(name_, p, 4);

  var _glGetBooleanv = _emscripten_glGetBooleanv;

  var _emscripten_glGetBufferParameteri64v = (target, value, data) => {
    if (!data) {
      // GLES2 specification does not specify how to behave if data is a null pointer. Since calling this function does not make sense
      // if data == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    writeI53ToI64(data, GLctx.getBufferParameter(target, value));
  };

  var _glGetBufferParameteri64v = _emscripten_glGetBufferParameteri64v;

  var _emscripten_glGetBufferParameteriv = (target, value, data) => {
    if (!data) {
      // GLES2 specification does not specify how to behave if data is a null
      // pointer. Since calling this function does not make sense if data ==
      // null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAP32[data >> 2] = GLctx.getBufferParameter(target, value);
  };

  var _glGetBufferParameteriv = _emscripten_glGetBufferParameteriv;

  var _emscripten_glGetError = () => {
    var error = GLctx.getError() || GL.lastError;
    GL.lastError = 0; /*GL_NO_ERROR*/
    return error;
  };

  var _glGetError = _emscripten_glGetError;

  var _emscripten_glGetFloatv = (name_, p) => emscriptenWebGLGet(name_, p, 2);

  var _glGetFloatv = _emscripten_glGetFloatv;

  var _emscripten_glGetFragDataLocation = (program, name) => {
    return GLctx.getFragDataLocation(GL.programs[program], UTF8ToString(name));
  };

  var _glGetFragDataLocation = _emscripten_glGetFragDataLocation;

  var _emscripten_glGetFramebufferAttachmentParameteriv = (target, attachment, pname, params) => {
    var result = GLctx.getFramebufferAttachmentParameter(target, attachment, pname);
    if (result instanceof WebGLRenderbuffer || result instanceof WebGLTexture) {
      result = result.name | 0;
    }
    HEAP32[params >> 2] = result;
  };

  var _glGetFramebufferAttachmentParameteriv = _emscripten_glGetFramebufferAttachmentParameteriv;

  var emscriptenWebGLGetIndexed = (target, index, data, type) => {
    if (!data) {
      // GLES2 specification does not specify how to behave if data is a null pointer. Since calling this function does not make sense
      // if data == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    var result = GLctx.getIndexedParameter(target, index);
    var ret;
    switch (typeof result) {
      case "boolean":
        ret = result ? 1 : 0;
        break;
      case "number":
        ret = result;
        break;
      case "object":
        if (result === null) {
          switch (target) {
            case 0x8c8f: // TRANSFORM_FEEDBACK_BUFFER_BINDING
            case 0x8a28: // UNIFORM_BUFFER_BINDING
              ret = 0;
              break;
            default: {
              GL.recordError(0x500); // GL_INVALID_ENUM
              return;
            }
          }
        } else if (result instanceof WebGLBuffer) {
          ret = result.name | 0;
        } else {
          GL.recordError(0x500); // GL_INVALID_ENUM
          return;
        }
        break;
      default:
        GL.recordError(0x500); // GL_INVALID_ENUM
        return;
    }

    switch (type) {
      case 1:
        writeI53ToI64(data, ret);
        break;
      case 0:
        HEAP32[data >> 2] = ret;
        break;
      case 2:
        HEAPF32[data >> 2] = ret;
        break;
      case 4:
        HEAP8[data] = ret ? 1 : 0;
        break;
      default:
        abort("internal emscriptenWebGLGetIndexed() error, bad type: " + type);
    }
  };

  var _emscripten_glGetInteger64i_v = (target, index, data) =>
    emscriptenWebGLGetIndexed(target, index, data, 1);

  var _glGetInteger64i_v = _emscripten_glGetInteger64i_v;

  var _emscripten_glGetInteger64v = (name_, p) => {
    emscriptenWebGLGet(name_, p, 1);
  };

  var _glGetInteger64v = _emscripten_glGetInteger64v;

  var _emscripten_glGetIntegeri_v = (target, index, data) =>
    emscriptenWebGLGetIndexed(target, index, data, 0);

  var _glGetIntegeri_v = _emscripten_glGetIntegeri_v;

  var _emscripten_glGetIntegerv = (name_, p) => emscriptenWebGLGet(name_, p, 0);

  var _glGetIntegerv = _emscripten_glGetIntegerv;

  var _emscripten_glGetInternalformativ = (target, internalformat, pname, bufSize, params) => {
    if (bufSize < 0) {
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    if (!params) {
      // GLES3 specification does not specify how to behave if values is a null pointer. Since calling this function does not make sense
      // if values == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    var ret = GLctx.getInternalformatParameter(target, internalformat, pname);
    if (ret === null) return;
    for (var i = 0; i < ret.length && i < bufSize; ++i) {
      HEAP32[(params + i * 4) >> 2] = ret[i];
    }
  };

  var _glGetInternalformativ = _emscripten_glGetInternalformativ;

  var _emscripten_glGetProgramInfoLog = (program, maxLength, length, infoLog) => {
    var log = GLctx.getProgramInfoLog(GL.programs[program]);
    if (log === null) log = "(unknown error)";
    var numBytesWrittenExclNull =
      maxLength > 0 && infoLog ? stringToUTF8(log, infoLog, maxLength) : 0;
    if (length) HEAP32[length >> 2] = numBytesWrittenExclNull;
  };

  var _glGetProgramInfoLog = _emscripten_glGetProgramInfoLog;

  var _emscripten_glGetProgramiv = (program, pname, p) => {
    if (!p) {
      // GLES2 specification does not specify how to behave if p is a null
      // pointer. Since calling this function does not make sense if p == null,
      // issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }

    if (program >= GL.counter) {
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }

    program = GL.programs[program];

    if (pname == 0x8b84) {
      // GL_INFO_LOG_LENGTH
      var log = GLctx.getProgramInfoLog(program);
      if (log === null) log = "(unknown error)";
      HEAP32[p >> 2] = log.length + 1;
    } else if (pname == 0x8b87 /* GL_ACTIVE_UNIFORM_MAX_LENGTH */) {
      if (!program.maxUniformLength) {
        var numActiveUniforms = GLctx.getProgramParameter(program, 0x8b86 /*GL_ACTIVE_UNIFORMS*/);
        for (var i = 0; i < numActiveUniforms; ++i) {
          program.maxUniformLength = Math.max(
            program.maxUniformLength,
            GLctx.getActiveUniform(program, i).name.length + 1,
          );
        }
      }
      HEAP32[p >> 2] = program.maxUniformLength;
    } else if (pname == 0x8b8a /* GL_ACTIVE_ATTRIBUTE_MAX_LENGTH */) {
      if (!program.maxAttributeLength) {
        var numActiveAttributes = GLctx.getProgramParameter(
          program,
          0x8b89 /*GL_ACTIVE_ATTRIBUTES*/,
        );
        for (var i = 0; i < numActiveAttributes; ++i) {
          program.maxAttributeLength = Math.max(
            program.maxAttributeLength,
            GLctx.getActiveAttrib(program, i).name.length + 1,
          );
        }
      }
      HEAP32[p >> 2] = program.maxAttributeLength;
    } else if (pname == 0x8a35 /* GL_ACTIVE_UNIFORM_BLOCK_MAX_NAME_LENGTH */) {
      if (!program.maxUniformBlockNameLength) {
        var numActiveUniformBlocks = GLctx.getProgramParameter(
          program,
          0x8a36 /*GL_ACTIVE_UNIFORM_BLOCKS*/,
        );
        for (var i = 0; i < numActiveUniformBlocks; ++i) {
          program.maxUniformBlockNameLength = Math.max(
            program.maxUniformBlockNameLength,
            GLctx.getActiveUniformBlockName(program, i).length + 1,
          );
        }
      }
      HEAP32[p >> 2] = program.maxUniformBlockNameLength;
    } else {
      HEAP32[p >> 2] = GLctx.getProgramParameter(program, pname);
    }
  };

  var _glGetProgramiv = _emscripten_glGetProgramiv;

  var _emscripten_glGetQueryObjectuiv = (id, pname, params) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if p == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    var query = GL.queries[id];
    var param = GLctx.getQueryParameter(query, pname);
    var ret;
    if (typeof param == "boolean") {
      ret = param ? 1 : 0;
    } else {
      ret = param;
    }
    HEAP32[params >> 2] = ret;
  };

  var _glGetQueryObjectuiv = _emscripten_glGetQueryObjectuiv;

  var _emscripten_glGetQueryiv = (target, pname, params) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if p == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAP32[params >> 2] = GLctx.getQuery(target, pname);
  };

  var _glGetQueryiv = _emscripten_glGetQueryiv;

  var _emscripten_glGetRenderbufferParameteriv = (target, pname, params) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if params == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAP32[params >> 2] = GLctx.getRenderbufferParameter(target, pname);
  };

  var _glGetRenderbufferParameteriv = _emscripten_glGetRenderbufferParameteriv;

  var _emscripten_glGetSamplerParameterfv = (sampler, pname, params) => {
    if (!params) {
      // GLES3 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if p == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAPF32[params >> 2] = GLctx.getSamplerParameter(GL.samplers[sampler], pname);
  };

  var _glGetSamplerParameterfv = _emscripten_glGetSamplerParameterfv;

  var _emscripten_glGetSamplerParameteriv = (sampler, pname, params) => {
    if (!params) {
      // GLES3 specification does not specify how to behave if params is a null pointer. Since calling this function does not make sense
      // if p == null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAP32[params >> 2] = GLctx.getSamplerParameter(GL.samplers[sampler], pname);
  };

  var _glGetSamplerParameteriv = _emscripten_glGetSamplerParameteriv;

  var _emscripten_glGetShaderInfoLog = (shader, maxLength, length, infoLog) => {
    var log = GLctx.getShaderInfoLog(GL.shaders[shader]);
    if (log === null) log = "(unknown error)";
    var numBytesWrittenExclNull =
      maxLength > 0 && infoLog ? stringToUTF8(log, infoLog, maxLength) : 0;
    if (length) HEAP32[length >> 2] = numBytesWrittenExclNull;
  };

  var _glGetShaderInfoLog = _emscripten_glGetShaderInfoLog;

  var _emscripten_glGetShaderPrecisionFormat = (shaderType, precisionType, range, precision) => {
    var result = GLctx.getShaderPrecisionFormat(shaderType, precisionType);
    HEAP32[range >> 2] = result.rangeMin;
    HEAP32[(range + 4) >> 2] = result.rangeMax;
    HEAP32[precision >> 2] = result.precision;
  };

  var _glGetShaderPrecisionFormat = _emscripten_glGetShaderPrecisionFormat;

  var stringToNewUTF8 = (str) => {
    var size = lengthBytesUTF8(str) + 1;
    var ret = _malloc(size);
    if (ret) stringToUTF8(str, ret, size);
    return ret;
  };

  var _emscripten_glGetString = (name_) => {
    var ret = GL.stringCache[name_];
    if (!ret) {
      switch (name_) {
        case 0x1f03 /* GL_EXTENSIONS */:
          ret = stringToNewUTF8(webglGetExtensions().join(" "));
          break;
        case 0x1f00 /* GL_VENDOR */:
        case 0x1f01 /* GL_RENDERER */:
        case 0x9245 /* UNMASKED_VENDOR_WEBGL */:
        case 0x9246 /* UNMASKED_RENDERER_WEBGL */:
          var s = GLctx.getParameter(name_);
          if (!s) {
            GL.recordError(0x500 /*GL_INVALID_ENUM*/);
          }
          ret = s ? stringToNewUTF8(s) : 0;
          break;

        case 0x1f02 /* GL_VERSION */:
          var webGLVersion = GLctx.getParameter(0x1f02 /*GL_VERSION*/);
          // return GLES version string corresponding to the version of the WebGL context
          var glVersion = `OpenGL ES 2.0 (${webGLVersion})`;
          if (true) glVersion = `OpenGL ES 3.0 (${webGLVersion})`;
          ret = stringToNewUTF8(glVersion);
          break;
        case 0x8b8c /* GL_SHADING_LANGUAGE_VERSION */:
          var glslVersion = GLctx.getParameter(0x8b8c /*GL_SHADING_LANGUAGE_VERSION*/);
          // extract the version number 'N.M' from the string 'WebGL GLSL ES N.M ...'
          var ver_re = /^WebGL GLSL ES ([0-9]\.[0-9][0-9]?)(?:$| .*)/;
          var ver_num = glslVersion.match(ver_re);
          if (ver_num !== null) {
            if (ver_num[1].length == 3) ver_num[1] = ver_num[1] + "0"; // ensure minor version has 2 digits
            glslVersion = `OpenGL ES GLSL ES ${ver_num[1]} (${glslVersion})`;
          }
          ret = stringToNewUTF8(glslVersion);
          break;
        default:
          GL.recordError(0x500 /*GL_INVALID_ENUM*/);
        // fall through
      }
      GL.stringCache[name_] = ret;
    }
    return ret;
  };

  var _glGetString = _emscripten_glGetString;

  var _emscripten_glGetStringi = (name, index) => {
    if (GL.currentContext.version < 2) {
      GL.recordError(0x502 /* GL_INVALID_OPERATION */); // Calling GLES3/WebGL2 function with a GLES2/WebGL1 context
      return 0;
    }
    var stringiCache = GL.stringiCache[name];
    if (stringiCache) {
      if (index < 0 || index >= stringiCache.length) {
        GL.recordError(0x501 /*GL_INVALID_VALUE*/);
        return 0;
      }
      return stringiCache[index];
    }
    switch (name) {
      case 0x1f03 /* GL_EXTENSIONS */:
        var exts = webglGetExtensions().map(stringToNewUTF8);
        stringiCache = GL.stringiCache[name] = exts;
        if (index < 0 || index >= stringiCache.length) {
          GL.recordError(0x501 /*GL_INVALID_VALUE*/);
          return 0;
        }
        return stringiCache[index];
      default:
        GL.recordError(0x500 /*GL_INVALID_ENUM*/);
        return 0;
    }
  };

  var _glGetStringi = _emscripten_glGetStringi;

  var _emscripten_glGetTexParameterfv = (target, pname, params) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null
      // pointer. Since calling this function does not make sense if p == null,
      // issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAPF32[params >> 2] = GLctx.getTexParameter(target, pname);
  };

  var _glGetTexParameterfv = _emscripten_glGetTexParameterfv;

  var _emscripten_glGetTexParameteriv = (target, pname, params) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null
      // pointer. Since calling this function does not make sense if p == null,
      // issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    HEAP32[params >> 2] = GLctx.getTexParameter(target, pname);
  };

  var _glGetTexParameteriv = _emscripten_glGetTexParameteriv;

  var _emscripten_glGetTransformFeedbackVarying = (
    program,
    index,
    bufSize,
    length,
    size,
    type,
    name,
  ) => {
    program = GL.programs[program];
    var info = GLctx.getTransformFeedbackVarying(program, index);
    if (!info) return; // If an error occurred, the return parameters length, size, type and name will be unmodified.

    if (name && bufSize > 0) {
      var numBytesWrittenExclNull = stringToUTF8(info.name, name, bufSize);
      if (length) HEAP32[length >> 2] = numBytesWrittenExclNull;
    } else {
      if (length) HEAP32[length >> 2] = 0;
    }

    if (size) HEAP32[size >> 2] = info.size;
    if (type) HEAP32[type >> 2] = info.type;
  };

  var _glGetTransformFeedbackVarying = _emscripten_glGetTransformFeedbackVarying;

  var _emscripten_glGetUniformBlockIndex = (program, uniformBlockName) => {
    return GLctx.getUniformBlockIndex(GL.programs[program], UTF8ToString(uniformBlockName));
  };

  var _glGetUniformBlockIndex = _emscripten_glGetUniformBlockIndex;

  var jstoi_q = (str) => parseInt(str);

  var webglGetLeftBracePos = (name) => name.slice(-1) == "]" && name.lastIndexOf("[");

  var webglPrepareUniformLocationsBeforeFirstUse = (program) => {
    var uniformLocsById = program.uniformLocsById, // Maps GLuint -> WebGLUniformLocation
      uniformSizeAndIdsByName = program.uniformSizeAndIdsByName, // Maps name -> [uniform array length, GLuint]
      i,
      j;

    // On the first time invocation of glGetUniformLocation on this shader program:
    // initialize cache data structures and discover which uniforms are arrays.
    if (!uniformLocsById) {
      // maps GLint integer locations to WebGLUniformLocations
      program.uniformLocsById = uniformLocsById = {};
      // maps integer locations back to uniform name strings, so that we can lazily fetch uniform array locations
      program.uniformArrayNamesById = {};

      var numActiveUniforms = GLctx.getProgramParameter(program, 0x8b86 /*GL_ACTIVE_UNIFORMS*/);
      for (i = 0; i < numActiveUniforms; ++i) {
        var u = GLctx.getActiveUniform(program, i);
        var nm = u.name;
        var sz = u.size;
        var lb = webglGetLeftBracePos(nm);
        var arrayName = lb > 0 ? nm.slice(0, lb) : nm;

        // Assign a new location.
        var id = program.uniformIdCounter;
        program.uniformIdCounter += sz;
        // Eagerly get the location of the uniformArray[0] base element.
        // The remaining indices >0 will be left for lazy evaluation to
        // improve performance. Those may never be needed to fetch, if the
        // application fills arrays always in full starting from the first
        // element of the array.
        uniformSizeAndIdsByName[arrayName] = [sz, id];

        // Store placeholder integers in place that highlight that these
        // >0 index locations are array indices pending population.
        for (j = 0; j < sz; ++j) {
          uniformLocsById[id] = j;
          program.uniformArrayNamesById[id++] = arrayName;
        }
      }
    }
  };

  var _emscripten_glGetUniformLocation = (program, name) => {
    name = UTF8ToString(name);

    if ((program = GL.programs[program])) {
      webglPrepareUniformLocationsBeforeFirstUse(program);
      var uniformLocsById = program.uniformLocsById; // Maps GLuint -> WebGLUniformLocation
      var arrayIndex = 0;
      var uniformBaseName = name;

      // Invariant: when populating integer IDs for uniform locations, we must
      // maintain the precondition that arrays reside in contiguous addresses,
      // i.e. for a 'vec4 colors[10];', colors[4] must be at location
      // colors[0]+4.  However, user might call glGetUniformLocation(program,
      // "colors") for an array, so we cannot discover based on the user input
      // arguments whether the uniform we are dealing with is an array. The only
      // way to discover which uniforms are arrays is to enumerate over all the
      // active uniforms in the program.
      var leftBrace = webglGetLeftBracePos(name);

      // If user passed an array accessor "[index]", parse the array index off the accessor.
      if (leftBrace > 0) {
        arrayIndex = jstoi_q(name.slice(leftBrace + 1)) >>> 0; // "index]", coerce parseInt(']') with >>>0 to treat "foo[]" as "foo[0]" and foo[-1] as unsigned out-of-bounds.
        uniformBaseName = name.slice(0, leftBrace);
      }

      // Have we cached the location of this uniform before?
      // A pair [array length, GLint of the uniform location]
      var sizeAndId = program.uniformSizeAndIdsByName[uniformBaseName];

      // If a uniform with this name exists, and if its index is within the
      // array limits (if it's even an array), query the WebGLlocation, or
      // return an existing cached location.
      if (sizeAndId && arrayIndex < sizeAndId[0]) {
        arrayIndex += sizeAndId[1]; // Add the base location of the uniform to the array index offset.
        if (
          (uniformLocsById[arrayIndex] =
            uniformLocsById[arrayIndex] || GLctx.getUniformLocation(program, name))
        ) {
          return arrayIndex;
        }
      }
    } else {
      // N.b. we are currently unable to distinguish between GL program IDs that
      // never existed vs GL program IDs that have been deleted, so report
      // GL_INVALID_VALUE in both cases.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
    }
    return -1;
  };

  var _glGetUniformLocation = _emscripten_glGetUniformLocation;

  var emscriptenWebGLGetVertexAttrib = (index, pname, params, type) => {
    if (!params) {
      // GLES2 specification does not specify how to behave if params is a null
      // pointer. Since calling this function does not make sense if params ==
      // null, issue a GL error to notify user about it.
      GL.recordError(0x501 /* GL_INVALID_VALUE */);
      return;
    }
    var data = GLctx.getVertexAttrib(index, pname);
    if (pname == 0x889f /*VERTEX_ATTRIB_ARRAY_BUFFER_BINDING*/) {
      HEAP32[params >> 2] = data && data["name"];
    } else if (typeof data == "number" || typeof data == "boolean") {
      switch (type) {
        case 0:
          HEAP32[params >> 2] = data;
          break;
        case 2:
          HEAPF32[params >> 2] = data;
          break;
        case 5:
          HEAP32[params >> 2] = Math.fround(data);
          break;
      }
    } else {
      for (var i = 0; i < data.length; i++) {
        switch (type) {
          case 0:
            HEAP32[(params + i * 4) >> 2] = data[i];
            break;
          case 2:
            HEAPF32[(params + i * 4) >> 2] = data[i];
            break;
          case 5:
            HEAP32[(params + i * 4) >> 2] = Math.fround(data[i]);
            break;
        }
      }
    }
  };

  var _emscripten_glGetVertexAttribIiv = (index, pname, params) => {
    // N.B. This function may only be called if the vertex attribute was specified using the function glVertexAttribI4iv(),
    // otherwise the results are undefined. (GLES3 spec 6.1.12)
    emscriptenWebGLGetVertexAttrib(index, pname, params, 0);
  };

  var _glGetVertexAttribIiv = _emscripten_glGetVertexAttribIiv;

  var _emscripten_glGetVertexAttribIuiv = _glGetVertexAttribIiv;

  var _glGetVertexAttribIuiv = _emscripten_glGetVertexAttribIuiv;

  var _emscripten_glGetVertexAttribfv = (index, pname, params) => {
    // N.B. This function may only be called if the vertex attribute was
    // specified using the function glVertexAttrib*f(), otherwise the results
    // are undefined. (GLES3 spec 6.1.12)
    emscriptenWebGLGetVertexAttrib(index, pname, params, 2);
  };

  var _glGetVertexAttribfv = _emscripten_glGetVertexAttribfv;

  var _emscripten_glGetVertexAttribiv = (index, pname, params) => {
    // N.B. This function may only be called if the vertex attribute was
    // specified using the function glVertexAttrib*f(), otherwise the results
    // are undefined. (GLES3 spec 6.1.12)
    emscriptenWebGLGetVertexAttrib(index, pname, params, 5);
  };

  var _glGetVertexAttribiv = _emscripten_glGetVertexAttribiv;

  var _emscripten_glHint = (x0, x1) => GLctx.hint(x0, x1);

  var _glHint = _emscripten_glHint;

  var tempFixedLengthArray = [];

  var _emscripten_glInvalidateSubFramebuffer = (
    target,
    numAttachments,
    attachments,
    x,
    y,
    width,
    height,
  ) => {
    var list = tempFixedLengthArray[numAttachments];
    for (var i = 0; i < numAttachments; i++) {
      list[i] = HEAP32[(attachments + i * 4) >> 2];
    }

    GLctx.invalidateSubFramebuffer(target, list, x, y, width, height);
  };

  var _glInvalidateSubFramebuffer = _emscripten_glInvalidateSubFramebuffer;

  var _emscripten_glIsBuffer = (buffer) => {
    var b = GL.buffers[buffer];
    if (!b) return 0;
    return GLctx.isBuffer(b);
  };

  var _glIsBuffer = _emscripten_glIsBuffer;

  var _emscripten_glIsEnabled = (x0) => GLctx.isEnabled(x0);

  var _glIsEnabled = _emscripten_glIsEnabled;

  var _emscripten_glIsFramebuffer = (framebuffer) => {
    var fb = GL.framebuffers[framebuffer];
    if (!fb) return 0;
    return GLctx.isFramebuffer(fb);
  };

  var _glIsFramebuffer = _emscripten_glIsFramebuffer;

  var _emscripten_glIsProgram = (program) => {
    program = GL.programs[program];
    if (!program) return 0;
    return GLctx.isProgram(program);
  };

  var _glIsProgram = _emscripten_glIsProgram;

  var _emscripten_glIsQuery = (id) => {
    var query = GL.queries[id];
    if (!query) return 0;
    return GLctx.isQuery(query);
  };

  var _glIsQuery = _emscripten_glIsQuery;

  var _emscripten_glIsRenderbuffer = (renderbuffer) => {
    var rb = GL.renderbuffers[renderbuffer];
    if (!rb) return 0;
    return GLctx.isRenderbuffer(rb);
  };

  var _glIsRenderbuffer = _emscripten_glIsRenderbuffer;

  var _emscripten_glIsSampler = (id) => {
    var sampler = GL.samplers[id];
    if (!sampler) return 0;
    return GLctx.isSampler(sampler);
  };

  var _glIsSampler = _emscripten_glIsSampler;

  var _emscripten_glIsShader = (shader) => {
    var s = GL.shaders[shader];
    if (!s) return 0;
    return GLctx.isShader(s);
  };

  var _glIsShader = _emscripten_glIsShader;

  var _emscripten_glIsSync = (sync) => GLctx.isSync(GL.syncs[sync]);

  var _glIsSync = _emscripten_glIsSync;

  var _emscripten_glIsTexture = (id) => {
    var texture = GL.textures[id];
    if (!texture) return 0;
    return GLctx.isTexture(texture);
  };

  var _glIsTexture = _emscripten_glIsTexture;

  var _emscripten_glIsTransformFeedback = (id) =>
    GLctx.isTransformFeedback(GL.transformFeedbacks[id]);

  var _glIsTransformFeedback = _emscripten_glIsTransformFeedback;

  var _emscripten_glIsVertexArray = (array) => {
    var vao = GL.vaos[array];
    if (!vao) return 0;
    return GLctx.isVertexArray(vao);
  };

  var _glIsVertexArray = _emscripten_glIsVertexArray;

  var _emscripten_glLineWidth = (x0) => GLctx.lineWidth(x0);

  var _glLineWidth = _emscripten_glLineWidth;

  var _emscripten_glPauseTransformFeedback = () => GLctx.pauseTransformFeedback();

  var _glPauseTransformFeedback = _emscripten_glPauseTransformFeedback;

  var _emscripten_glPixelStorei = (pname, param) => {
    if (pname == 3317) {
      GL.unpackAlignment = param;
    } else if (pname == 3314) {
      GL.unpackRowLength = param;
    }
    GLctx.pixelStorei(pname, param);
  };

  var _glPixelStorei = _emscripten_glPixelStorei;

  var _emscripten_glPolygonOffset = (x0, x1) => GLctx.polygonOffset(x0, x1);

  var _glPolygonOffset = _emscripten_glPolygonOffset;

  var _emscripten_glProgramParameteri = (program, pname, value) => {
    GL.recordError(0x500 /*GL_INVALID_ENUM*/);
  };

  var _glProgramParameteri = _emscripten_glProgramParameteri;

  var computeUnpackAlignedImageSize = (width, height, sizePerPixel) => {
    function roundedToNextMultipleOf(x, y) {
      return (x + y - 1) & -y;
    }
    var plainRowSize = (GL.unpackRowLength || width) * sizePerPixel;
    var alignedRowSize = roundedToNextMultipleOf(plainRowSize, GL.unpackAlignment);
    return height * alignedRowSize;
  };

  var colorChannelsInGlTextureFormat = (format) => {
    // Micro-optimizations for size: map format to size by subtracting smallest
    // enum value (0x1902) from all values first.  Also omit the most common
    // size value (1) from the list, which is assumed by formats not on the
    // list.
    var colorChannels = {
      // 0x1902 /* GL_DEPTH_COMPONENT */ - 0x1902: 1,
      // 0x1906 /* GL_ALPHA */ - 0x1902: 1,
      5: 3,
      6: 4,
      // 0x1909 /* GL_LUMINANCE */ - 0x1902: 1,
      8: 2,
      29502: 3,
      29504: 4,
      // 0x1903 /* GL_RED */ - 0x1902: 1,
      26917: 2,
      26918: 2,
      // 0x8D94 /* GL_RED_INTEGER */ - 0x1902: 1,
      29846: 3,
      29847: 4,
    };
    return colorChannels[format - 0x1902] || 1;
  };

  var heapObjectForWebGLType = (type) => {
    // Micro-optimization for size: Subtract lowest GL enum number (0x1400/* GL_BYTE */) from type to compare
    // smaller values for the heap, for shorter generated code size.
    // Also the type HEAPU16 is not tested for explicitly, but any unrecognized type will return out HEAPU16.
    // (since most types are HEAPU16)
    type -= 0x1400;
    if (type == 0) return HEAP8;

    if (type == 1) return HEAPU8;

    if (type == 2) return HEAP16;

    if (type == 4) return HEAP32;

    if (type == 6) return HEAPF32;

    if (type == 5 || type == 28922 || type == 28520 || type == 30779 || type == 30782)
      return HEAPU32;

    return HEAPU16;
  };

  var toTypedArrayIndex = (pointer, heap) => pointer >>> (31 - Math.clz32(heap.BYTES_PER_ELEMENT));

  var emscriptenWebGLGetTexPixelData = (type, format, width, height, pixels) => {
    var heap = heapObjectForWebGLType(type);
    var sizePerPixel = colorChannelsInGlTextureFormat(format) * heap.BYTES_PER_ELEMENT;
    var bytes = computeUnpackAlignedImageSize(width, height, sizePerPixel);
    return heap.subarray(toTypedArrayIndex(pixels, heap), toTypedArrayIndex(pixels + bytes, heap));
  };

  var _emscripten_glReadPixels = (x, y, width, height, format, type, pixels) => {
    if (true) {
      if (GLctx.currentPixelPackBufferBinding) {
        GLctx.readPixels(x, y, width, height, format, type, pixels);
        return;
      }
    }
    var pixelData = emscriptenWebGLGetTexPixelData(type, format, width, height, pixels);
    if (!pixelData) {
      GL.recordError(0x500 /*GL_INVALID_ENUM*/);
      return;
    }
    GLctx.readPixels(x, y, width, height, format, type, pixelData);
  };

  var _glReadPixels = _emscripten_glReadPixels;

  var _emscripten_glRenderbufferStorage = (x0, x1, x2, x3) =>
    GLctx.renderbufferStorage(x0, x1, x2, x3);

  var _glRenderbufferStorage = _emscripten_glRenderbufferStorage;

  var _emscripten_glRenderbufferStorageMultisample = (x0, x1, x2, x3, x4) =>
    GLctx.renderbufferStorageMultisample(x0, x1, x2, x3, x4);

  var _glRenderbufferStorageMultisample = _emscripten_glRenderbufferStorageMultisample;

  var _emscripten_glResumeTransformFeedback = () => GLctx.resumeTransformFeedback();

  var _glResumeTransformFeedback = _emscripten_glResumeTransformFeedback;

  var _emscripten_glSampleCoverage = (value, invert) => {
    GLctx.sampleCoverage(value, !!invert);
  };

  var _glSampleCoverage = _emscripten_glSampleCoverage;

  var _emscripten_glSamplerParameterf = (sampler, pname, param) => {
    GLctx.samplerParameterf(GL.samplers[sampler], pname, param);
  };

  var _glSamplerParameterf = _emscripten_glSamplerParameterf;

  var _emscripten_glSamplerParameterfv = (sampler, pname, params) => {
    var param = HEAPF32[params >> 2];
    GLctx.samplerParameterf(GL.samplers[sampler], pname, param);
  };

  var _glSamplerParameterfv = _emscripten_glSamplerParameterfv;

  var _emscripten_glSamplerParameteri = (sampler, pname, param) => {
    GLctx.samplerParameteri(GL.samplers[sampler], pname, param);
  };

  var _glSamplerParameteri = _emscripten_glSamplerParameteri;

  var _emscripten_glSamplerParameteriv = (sampler, pname, params) => {
    var param = HEAP32[params >> 2];
    GLctx.samplerParameteri(GL.samplers[sampler], pname, param);
  };

  var _glSamplerParameteriv = _emscripten_glSamplerParameteriv;

  var _emscripten_glScissor = (x0, x1, x2, x3) => GLctx.scissor(x0, x1, x2, x3);

  var _glScissor = _emscripten_glScissor;

  var _emscripten_glStencilFunc = (x0, x1, x2) => GLctx.stencilFunc(x0, x1, x2);

  var _glStencilFunc = _emscripten_glStencilFunc;

  var _emscripten_glStencilFuncSeparate = (x0, x1, x2, x3) =>
    GLctx.stencilFuncSeparate(x0, x1, x2, x3);

  var _glStencilFuncSeparate = _emscripten_glStencilFuncSeparate;

  var _emscripten_glStencilMask = (x0) => GLctx.stencilMask(x0);

  var _glStencilMask = _emscripten_glStencilMask;

  var _emscripten_glStencilMaskSeparate = (x0, x1) => GLctx.stencilMaskSeparate(x0, x1);

  var _glStencilMaskSeparate = _emscripten_glStencilMaskSeparate;

  var _emscripten_glStencilOp = (x0, x1, x2) => GLctx.stencilOp(x0, x1, x2);

  var _glStencilOp = _emscripten_glStencilOp;

  var _emscripten_glStencilOpSeparate = (x0, x1, x2, x3) => GLctx.stencilOpSeparate(x0, x1, x2, x3);

  var _glStencilOpSeparate = _emscripten_glStencilOpSeparate;

  var _emscripten_glTexImage2D = (
    target,
    level,
    internalFormat,
    width,
    height,
    border,
    format,
    type,
    pixels,
  ) => {
    if (true) {
      if (GLctx.currentPixelUnpackBufferBinding) {
        GLctx.texImage2D(
          target,
          level,
          internalFormat,
          width,
          height,
          border,
          format,
          type,
          pixels,
        );
        return;
      }
    }
    var pixelData = pixels
      ? emscriptenWebGLGetTexPixelData(type, format, width, height, pixels)
      : null;
    GLctx.texImage2D(target, level, internalFormat, width, height, border, format, type, pixelData);
  };

  var _glTexImage2D = _emscripten_glTexImage2D;

  var _emscripten_glTexImage3D = (
    target,
    level,
    internalFormat,
    width,
    height,
    depth,
    border,
    format,
    type,
    pixels,
  ) => {
    if (GLctx.currentPixelUnpackBufferBinding) {
      GLctx.texImage3D(
        target,
        level,
        internalFormat,
        width,
        height,
        depth,
        border,
        format,
        type,
        pixels,
      );
    } else if (pixels) {
      var heap = heapObjectForWebGLType(type);
      var pixelData = emscriptenWebGLGetTexPixelData(type, format, width, height * depth, pixels);
      GLctx.texImage3D(
        target,
        level,
        internalFormat,
        width,
        height,
        depth,
        border,
        format,
        type,
        pixelData,
      );
    } else {
      GLctx.texImage3D(
        target,
        level,
        internalFormat,
        width,
        height,
        depth,
        border,
        format,
        type,
        null,
      );
    }
  };

  var _glTexImage3D = _emscripten_glTexImage3D;

  var _emscripten_glTexParameterf = (x0, x1, x2) => GLctx.texParameterf(x0, x1, x2);

  var _glTexParameterf = _emscripten_glTexParameterf;

  var _emscripten_glTexParameterfv = (target, pname, params) => {
    var param = HEAPF32[params >> 2];
    GLctx.texParameterf(target, pname, param);
  };

  var _glTexParameterfv = _emscripten_glTexParameterfv;

  var _emscripten_glTexParameteri = (x0, x1, x2) => GLctx.texParameteri(x0, x1, x2);

  var _glTexParameteri = _emscripten_glTexParameteri;

  var _emscripten_glTexParameteriv = (target, pname, params) => {
    var param = HEAP32[params >> 2];
    GLctx.texParameteri(target, pname, param);
  };

  var _glTexParameteriv = _emscripten_glTexParameteriv;

  var _emscripten_glTexStorage2D = (x0, x1, x2, x3, x4) => GLctx.texStorage2D(x0, x1, x2, x3, x4);

  var _glTexStorage2D = _emscripten_glTexStorage2D;

  var _emscripten_glTexStorage3D = (x0, x1, x2, x3, x4, x5) =>
    GLctx.texStorage3D(x0, x1, x2, x3, x4, x5);

  var _glTexStorage3D = _emscripten_glTexStorage3D;

  var _emscripten_glTexSubImage2D = (
    target,
    level,
    xoffset,
    yoffset,
    width,
    height,
    format,
    type,
    pixels,
  ) => {
    if (true) {
      if (GLctx.currentPixelUnpackBufferBinding) {
        GLctx.texSubImage2D(target, level, xoffset, yoffset, width, height, format, type, pixels);
        return;
      }
    }
    var pixelData = pixels
      ? emscriptenWebGLGetTexPixelData(type, format, width, height, pixels)
      : null;
    GLctx.texSubImage2D(target, level, xoffset, yoffset, width, height, format, type, pixelData);
  };

  var _glTexSubImage2D = _emscripten_glTexSubImage2D;

  var _emscripten_glTexSubImage3D = (
    target,
    level,
    xoffset,
    yoffset,
    zoffset,
    width,
    height,
    depth,
    format,
    type,
    pixels,
  ) => {
    if (GLctx.currentPixelUnpackBufferBinding) {
      GLctx.texSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        type,
        pixels,
      );
    } else if (pixels) {
      var heap = heapObjectForWebGLType(type);
      var pixelData = emscriptenWebGLGetTexPixelData(type, format, width, height * depth, pixels);
      GLctx.texSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        type,
        pixelData,
      );
    } else {
      GLctx.texSubImage3D(
        target,
        level,
        xoffset,
        yoffset,
        zoffset,
        width,
        height,
        depth,
        format,
        type,
        null,
      );
    }
  };

  var _glTexSubImage3D = _emscripten_glTexSubImage3D;

  var webglGetProgramUniformLocation = (program, location) => {
    if (program) {
      var webglLoc = program.uniformLocsById[location];
      // program.uniformLocsById[location] stores either an integer, or a
      // WebGLUniformLocation.
      // If an integer, we have not yet bound the location, so do it now. The
      // integer value specifies the array index we should bind to.
      if (typeof webglLoc == "number") {
        program.uniformLocsById[location] = webglLoc = GLctx.getUniformLocation(
          program,
          program.uniformArrayNamesById[location] + (webglLoc > 0 ? `[${webglLoc}]` : ""),
        );
      }
      // Else an already cached WebGLUniformLocation, return it.
      return webglLoc;
    } else {
      GL.recordError(0x502 /*GL_INVALID_OPERATION*/);
    }
  };

  var webglGetUniformLocation = (location) => {
    return webglGetProgramUniformLocation(GLctx.currentProgram, location);
  };

  var _emscripten_glUniform1f = (location, v0) => {
    GLctx.uniform1f(webglGetUniformLocation(location), v0);
  };

  var _glUniform1f = _emscripten_glUniform1f;

  var miniTempWebGLFloatBuffers = [];

  var _emscripten_glUniform1fv = (location, count, value) => {
    if (count <= 288) {
      // avoid allocation when uploading few enough uniforms
      var view = miniTempWebGLFloatBuffers[count];
      for (var i = 0; i < count; ++i) {
        view[i] = HEAPF32[(value + 4 * i) >> 2];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 4) >> 2);
    }
    GLctx.uniform1fv(webglGetUniformLocation(location), view);
  };

  var _glUniform1fv = _emscripten_glUniform1fv;

  var _emscripten_glUniform1i = (location, v0) => {
    GLctx.uniform1i(webglGetUniformLocation(location), v0);
  };

  var _glUniform1i = _emscripten_glUniform1i;

  var miniTempWebGLIntBuffers = [];

  var _emscripten_glUniform1iv = (location, count, value) => {
    if (count <= 288) {
      // avoid allocation when uploading few enough uniforms
      var view = miniTempWebGLIntBuffers[count];
      for (var i = 0; i < count; ++i) {
        view[i] = HEAP32[(value + 4 * i) >> 2];
      }
    } else {
      var view = HEAP32.subarray(value >> 2, (value + count * 4) >> 2);
    }
    GLctx.uniform1iv(webglGetUniformLocation(location), view);
  };

  var _glUniform1iv = _emscripten_glUniform1iv;

  var _emscripten_glUniform1ui = (location, v0) => {
    GLctx.uniform1ui(webglGetUniformLocation(location), v0);
  };

  var _glUniform1ui = _emscripten_glUniform1ui;

  var _emscripten_glUniform1uiv = (location, count, value) => {
    count && GLctx.uniform1uiv(webglGetUniformLocation(location), HEAPU32, value >> 2, count);
  };

  var _glUniform1uiv = _emscripten_glUniform1uiv;

  var _emscripten_glUniform2f = (location, v0, v1) => {
    GLctx.uniform2f(webglGetUniformLocation(location), v0, v1);
  };

  var _glUniform2f = _emscripten_glUniform2f;

  var _emscripten_glUniform2fv = (location, count, value) => {
    if (count <= 144) {
      // avoid allocation when uploading few enough uniforms
      count *= 2;
      var view = miniTempWebGLFloatBuffers[count];
      for (var i = 0; i < count; i += 2) {
        view[i] = HEAPF32[(value + 4 * i) >> 2];
        view[i + 1] = HEAPF32[(value + (4 * i + 4)) >> 2];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 8) >> 2);
    }
    GLctx.uniform2fv(webglGetUniformLocation(location), view);
  };

  var _glUniform2fv = _emscripten_glUniform2fv;

  var _emscripten_glUniform2i = (location, v0, v1) => {
    GLctx.uniform2i(webglGetUniformLocation(location), v0, v1);
  };

  var _glUniform2i = _emscripten_glUniform2i;

  var _emscripten_glUniform2iv = (location, count, value) => {
    if (count <= 144) {
      // avoid allocation when uploading few enough uniforms
      count *= 2;
      var view = miniTempWebGLIntBuffers[count];
      for (var i = 0; i < count; i += 2) {
        view[i] = HEAP32[(value + 4 * i) >> 2];
        view[i + 1] = HEAP32[(value + (4 * i + 4)) >> 2];
      }
    } else {
      var view = HEAP32.subarray(value >> 2, (value + count * 8) >> 2);
    }
    GLctx.uniform2iv(webglGetUniformLocation(location), view);
  };

  var _glUniform2iv = _emscripten_glUniform2iv;

  var _emscripten_glUniform2ui = (location, v0, v1) => {
    GLctx.uniform2ui(webglGetUniformLocation(location), v0, v1);
  };

  var _glUniform2ui = _emscripten_glUniform2ui;

  var _emscripten_glUniform2uiv = (location, count, value) => {
    count && GLctx.uniform2uiv(webglGetUniformLocation(location), HEAPU32, value >> 2, count * 2);
  };

  var _glUniform2uiv = _emscripten_glUniform2uiv;

  var _emscripten_glUniform3f = (location, v0, v1, v2) => {
    GLctx.uniform3f(webglGetUniformLocation(location), v0, v1, v2);
  };

  var _glUniform3f = _emscripten_glUniform3f;

  var _emscripten_glUniform3fv = (location, count, value) => {
    if (count <= 96) {
      // avoid allocation when uploading few enough uniforms
      count *= 3;
      var view = miniTempWebGLFloatBuffers[count];
      for (var i = 0; i < count; i += 3) {
        view[i] = HEAPF32[(value + 4 * i) >> 2];
        view[i + 1] = HEAPF32[(value + (4 * i + 4)) >> 2];
        view[i + 2] = HEAPF32[(value + (4 * i + 8)) >> 2];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 12) >> 2);
    }
    GLctx.uniform3fv(webglGetUniformLocation(location), view);
  };

  var _glUniform3fv = _emscripten_glUniform3fv;

  var _emscripten_glUniform3i = (location, v0, v1, v2) => {
    GLctx.uniform3i(webglGetUniformLocation(location), v0, v1, v2);
  };

  var _glUniform3i = _emscripten_glUniform3i;

  var _emscripten_glUniform3iv = (location, count, value) => {
    if (count <= 96) {
      // avoid allocation when uploading few enough uniforms
      count *= 3;
      var view = miniTempWebGLIntBuffers[count];
      for (var i = 0; i < count; i += 3) {
        view[i] = HEAP32[(value + 4 * i) >> 2];
        view[i + 1] = HEAP32[(value + (4 * i + 4)) >> 2];
        view[i + 2] = HEAP32[(value + (4 * i + 8)) >> 2];
      }
    } else {
      var view = HEAP32.subarray(value >> 2, (value + count * 12) >> 2);
    }
    GLctx.uniform3iv(webglGetUniformLocation(location), view);
  };

  var _glUniform3iv = _emscripten_glUniform3iv;

  var _emscripten_glUniform3ui = (location, v0, v1, v2) => {
    GLctx.uniform3ui(webglGetUniformLocation(location), v0, v1, v2);
  };

  var _glUniform3ui = _emscripten_glUniform3ui;

  var _emscripten_glUniform3uiv = (location, count, value) => {
    count && GLctx.uniform3uiv(webglGetUniformLocation(location), HEAPU32, value >> 2, count * 3);
  };

  var _glUniform3uiv = _emscripten_glUniform3uiv;

  var _emscripten_glUniform4f = (location, v0, v1, v2, v3) => {
    GLctx.uniform4f(webglGetUniformLocation(location), v0, v1, v2, v3);
  };

  var _glUniform4f = _emscripten_glUniform4f;

  var _emscripten_glUniform4fv = (location, count, value) => {
    if (count <= 72) {
      // avoid allocation when uploading few enough uniforms
      var view = miniTempWebGLFloatBuffers[4 * count];
      // hoist the heap out of the loop for size and for pthreads+growth.
      var heap = HEAPF32;
      value = value >> 2;
      count *= 4;
      for (var i = 0; i < count; i += 4) {
        var dst = value + i;
        view[i] = heap[dst];
        view[i + 1] = heap[dst + 1];
        view[i + 2] = heap[dst + 2];
        view[i + 3] = heap[dst + 3];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 16) >> 2);
    }
    GLctx.uniform4fv(webglGetUniformLocation(location), view);
  };

  var _glUniform4fv = _emscripten_glUniform4fv;

  var _emscripten_glUniform4i = (location, v0, v1, v2, v3) => {
    GLctx.uniform4i(webglGetUniformLocation(location), v0, v1, v2, v3);
  };

  var _glUniform4i = _emscripten_glUniform4i;

  var _emscripten_glUniform4iv = (location, count, value) => {
    if (count <= 72) {
      // avoid allocation when uploading few enough uniforms
      count *= 4;
      var view = miniTempWebGLIntBuffers[count];
      for (var i = 0; i < count; i += 4) {
        view[i] = HEAP32[(value + 4 * i) >> 2];
        view[i + 1] = HEAP32[(value + (4 * i + 4)) >> 2];
        view[i + 2] = HEAP32[(value + (4 * i + 8)) >> 2];
        view[i + 3] = HEAP32[(value + (4 * i + 12)) >> 2];
      }
    } else {
      var view = HEAP32.subarray(value >> 2, (value + count * 16) >> 2);
    }
    GLctx.uniform4iv(webglGetUniformLocation(location), view);
  };

  var _glUniform4iv = _emscripten_glUniform4iv;

  var _emscripten_glUniform4ui = (location, v0, v1, v2, v3) => {
    GLctx.uniform4ui(webglGetUniformLocation(location), v0, v1, v2, v3);
  };

  var _glUniform4ui = _emscripten_glUniform4ui;

  var _emscripten_glUniform4uiv = (location, count, value) => {
    count && GLctx.uniform4uiv(webglGetUniformLocation(location), HEAPU32, value >> 2, count * 4);
  };

  var _glUniform4uiv = _emscripten_glUniform4uiv;

  var _emscripten_glUniformBlockBinding = (program, uniformBlockIndex, uniformBlockBinding) => {
    program = GL.programs[program];

    GLctx.uniformBlockBinding(program, uniformBlockIndex, uniformBlockBinding);
  };

  var _glUniformBlockBinding = _emscripten_glUniformBlockBinding;

  var _emscripten_glUniformMatrix2fv = (location, count, transpose, value) => {
    if (count <= 72) {
      // avoid allocation when uploading few enough uniforms
      count *= 4;
      var view = miniTempWebGLFloatBuffers[count];
      for (var i = 0; i < count; i += 4) {
        view[i] = HEAPF32[(value + 4 * i) >> 2];
        view[i + 1] = HEAPF32[(value + (4 * i + 4)) >> 2];
        view[i + 2] = HEAPF32[(value + (4 * i + 8)) >> 2];
        view[i + 3] = HEAPF32[(value + (4 * i + 12)) >> 2];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 16) >> 2);
    }
    GLctx.uniformMatrix2fv(webglGetUniformLocation(location), !!transpose, view);
  };

  var _glUniformMatrix2fv = _emscripten_glUniformMatrix2fv;

  var _emscripten_glUniformMatrix2x3fv = (location, count, transpose, value) => {
    count &&
      GLctx.uniformMatrix2x3fv(
        webglGetUniformLocation(location),
        !!transpose,
        HEAPF32,
        value >> 2,
        count * 6,
      );
  };

  var _glUniformMatrix2x3fv = _emscripten_glUniformMatrix2x3fv;

  var _emscripten_glUniformMatrix2x4fv = (location, count, transpose, value) => {
    count &&
      GLctx.uniformMatrix2x4fv(
        webglGetUniformLocation(location),
        !!transpose,
        HEAPF32,
        value >> 2,
        count * 8,
      );
  };

  var _glUniformMatrix2x4fv = _emscripten_glUniformMatrix2x4fv;

  var _emscripten_glUniformMatrix3fv = (location, count, transpose, value) => {
    if (count <= 32) {
      // avoid allocation when uploading few enough uniforms
      count *= 9;
      var view = miniTempWebGLFloatBuffers[count];
      for (var i = 0; i < count; i += 9) {
        view[i] = HEAPF32[(value + 4 * i) >> 2];
        view[i + 1] = HEAPF32[(value + (4 * i + 4)) >> 2];
        view[i + 2] = HEAPF32[(value + (4 * i + 8)) >> 2];
        view[i + 3] = HEAPF32[(value + (4 * i + 12)) >> 2];
        view[i + 4] = HEAPF32[(value + (4 * i + 16)) >> 2];
        view[i + 5] = HEAPF32[(value + (4 * i + 20)) >> 2];
        view[i + 6] = HEAPF32[(value + (4 * i + 24)) >> 2];
        view[i + 7] = HEAPF32[(value + (4 * i + 28)) >> 2];
        view[i + 8] = HEAPF32[(value + (4 * i + 32)) >> 2];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 36) >> 2);
    }
    GLctx.uniformMatrix3fv(webglGetUniformLocation(location), !!transpose, view);
  };

  var _glUniformMatrix3fv = _emscripten_glUniformMatrix3fv;

  var _emscripten_glUniformMatrix3x2fv = (location, count, transpose, value) => {
    count &&
      GLctx.uniformMatrix3x2fv(
        webglGetUniformLocation(location),
        !!transpose,
        HEAPF32,
        value >> 2,
        count * 6,
      );
  };

  var _glUniformMatrix3x2fv = _emscripten_glUniformMatrix3x2fv;

  var _emscripten_glUniformMatrix3x4fv = (location, count, transpose, value) => {
    count &&
      GLctx.uniformMatrix3x4fv(
        webglGetUniformLocation(location),
        !!transpose,
        HEAPF32,
        value >> 2,
        count * 12,
      );
  };

  var _glUniformMatrix3x4fv = _emscripten_glUniformMatrix3x4fv;

  var _emscripten_glUniformMatrix4fv = (location, count, transpose, value) => {
    if (count <= 18) {
      // avoid allocation when uploading few enough uniforms
      var view = miniTempWebGLFloatBuffers[16 * count];
      // hoist the heap out of the loop for size and for pthreads+growth.
      var heap = HEAPF32;
      value = value >> 2;
      count *= 16;
      for (var i = 0; i < count; i += 16) {
        var dst = value + i;
        view[i] = heap[dst];
        view[i + 1] = heap[dst + 1];
        view[i + 2] = heap[dst + 2];
        view[i + 3] = heap[dst + 3];
        view[i + 4] = heap[dst + 4];
        view[i + 5] = heap[dst + 5];
        view[i + 6] = heap[dst + 6];
        view[i + 7] = heap[dst + 7];
        view[i + 8] = heap[dst + 8];
        view[i + 9] = heap[dst + 9];
        view[i + 10] = heap[dst + 10];
        view[i + 11] = heap[dst + 11];
        view[i + 12] = heap[dst + 12];
        view[i + 13] = heap[dst + 13];
        view[i + 14] = heap[dst + 14];
        view[i + 15] = heap[dst + 15];
      }
    } else {
      var view = HEAPF32.subarray(value >> 2, (value + count * 64) >> 2);
    }
    GLctx.uniformMatrix4fv(webglGetUniformLocation(location), !!transpose, view);
  };

  var _glUniformMatrix4fv = _emscripten_glUniformMatrix4fv;

  var _emscripten_glUniformMatrix4x2fv = (location, count, transpose, value) => {
    count &&
      GLctx.uniformMatrix4x2fv(
        webglGetUniformLocation(location),
        !!transpose,
        HEAPF32,
        value >> 2,
        count * 8,
      );
  };

  var _glUniformMatrix4x2fv = _emscripten_glUniformMatrix4x2fv;

  var _emscripten_glUniformMatrix4x3fv = (location, count, transpose, value) => {
    count &&
      GLctx.uniformMatrix4x3fv(
        webglGetUniformLocation(location),
        !!transpose,
        HEAPF32,
        value >> 2,
        count * 12,
      );
  };

  var _glUniformMatrix4x3fv = _emscripten_glUniformMatrix4x3fv;

  var _emscripten_glUseProgram = (program) => {
    program = GL.programs[program];
    GLctx.useProgram(program);
    // Record the currently active program so that we can access the uniform
    // mapping table of that program.
    GLctx.currentProgram = program;
  };

  var _glUseProgram = _emscripten_glUseProgram;

  var _emscripten_glValidateProgram = (program) => {
    GLctx.validateProgram(GL.programs[program]);
  };

  var _glValidateProgram = _emscripten_glValidateProgram;

  var _emscripten_glVertexAttrib1f = (x0, x1) => GLctx.vertexAttrib1f(x0, x1);

  var _glVertexAttrib1f = _emscripten_glVertexAttrib1f;

  var _emscripten_glVertexAttrib1fv = (index, v) => {
    GLctx.vertexAttrib1f(index, HEAPF32[v >> 2]);
  };

  var _glVertexAttrib1fv = _emscripten_glVertexAttrib1fv;

  var _emscripten_glVertexAttrib2f = (x0, x1, x2) => GLctx.vertexAttrib2f(x0, x1, x2);

  var _glVertexAttrib2f = _emscripten_glVertexAttrib2f;

  var _emscripten_glVertexAttrib2fv = (index, v) => {
    GLctx.vertexAttrib2f(index, HEAPF32[v >> 2], HEAPF32[(v + 4) >> 2]);
  };

  var _glVertexAttrib2fv = _emscripten_glVertexAttrib2fv;

  var _emscripten_glVertexAttrib3f = (x0, x1, x2, x3) => GLctx.vertexAttrib3f(x0, x1, x2, x3);

  var _glVertexAttrib3f = _emscripten_glVertexAttrib3f;

  var _emscripten_glVertexAttrib3fv = (index, v) => {
    GLctx.vertexAttrib3f(index, HEAPF32[v >> 2], HEAPF32[(v + 4) >> 2], HEAPF32[(v + 8) >> 2]);
  };

  var _glVertexAttrib3fv = _emscripten_glVertexAttrib3fv;

  var _emscripten_glVertexAttrib4f = (x0, x1, x2, x3, x4) =>
    GLctx.vertexAttrib4f(x0, x1, x2, x3, x4);

  var _glVertexAttrib4f = _emscripten_glVertexAttrib4f;

  var _emscripten_glVertexAttrib4fv = (index, v) => {
    GLctx.vertexAttrib4f(
      index,
      HEAPF32[v >> 2],
      HEAPF32[(v + 4) >> 2],
      HEAPF32[(v + 8) >> 2],
      HEAPF32[(v + 12) >> 2],
    );
  };

  var _glVertexAttrib4fv = _emscripten_glVertexAttrib4fv;

  var _emscripten_glVertexAttribDivisor = (index, divisor) => {
    GLctx.vertexAttribDivisor(index, divisor);
  };

  var _glVertexAttribDivisor = _emscripten_glVertexAttribDivisor;

  var _emscripten_glVertexAttribI4i = (x0, x1, x2, x3, x4) =>
    GLctx.vertexAttribI4i(x0, x1, x2, x3, x4);

  var _glVertexAttribI4i = _emscripten_glVertexAttribI4i;

  var _emscripten_glVertexAttribI4iv = (index, v) => {
    GLctx.vertexAttribI4i(
      index,
      HEAP32[v >> 2],
      HEAP32[(v + 4) >> 2],
      HEAP32[(v + 8) >> 2],
      HEAP32[(v + 12) >> 2],
    );
  };

  var _glVertexAttribI4iv = _emscripten_glVertexAttribI4iv;

  var _emscripten_glVertexAttribI4ui = (x0, x1, x2, x3, x4) =>
    GLctx.vertexAttribI4ui(x0, x1, x2, x3, x4);

  var _glVertexAttribI4ui = _emscripten_glVertexAttribI4ui;

  var _emscripten_glVertexAttribI4uiv = (index, v) => {
    GLctx.vertexAttribI4ui(
      index,
      HEAPU32[v >> 2],
      HEAPU32[(v + 4) >> 2],
      HEAPU32[(v + 8) >> 2],
      HEAPU32[(v + 12) >> 2],
    );
  };

  var _glVertexAttribI4uiv = _emscripten_glVertexAttribI4uiv;

  var _emscripten_glVertexAttribIPointer = (index, size, type, stride, ptr) => {
    GLctx.vertexAttribIPointer(index, size, type, stride, ptr);
  };

  var _glVertexAttribIPointer = _emscripten_glVertexAttribIPointer;

  var _emscripten_glVertexAttribPointer = (index, size, type, normalized, stride, ptr) => {
    GLctx.vertexAttribPointer(index, size, type, !!normalized, stride, ptr);
  };

  var _glVertexAttribPointer = _emscripten_glVertexAttribPointer;

  var _emscripten_glViewport = (x0, x1, x2, x3) => GLctx.viewport(x0, x1, x2, x3);

  var _glViewport = _emscripten_glViewport;

  var _emscripten_glWaitSync = (sync, flags, timeout) => {
    // See WebGL2 vs GLES3 difference on GL_TIMEOUT_IGNORED above (https://www.khronos.org/registry/webgl/specs/latest/2.0/#5.15)
    timeout = Number(timeout);
    GLctx.waitSync(GL.syncs[sync], flags, timeout);
  };

  var _glWaitSync = _emscripten_glWaitSync;

  for (let i = 0; i < 32; ++i) tempFixedLengthArray.push(new Array(i));

  var miniTempWebGLFloatBuffersStorage = new Float32Array(288);

  for (/**@suppress{duplicate}*/ var i = 0; i <= 288; ++i) {
    miniTempWebGLFloatBuffers[i] = miniTempWebGLFloatBuffersStorage.subarray(0, i);
  }

  var miniTempWebGLIntBuffersStorage = new Int32Array(288);

  for (/**@suppress{duplicate}*/ var i = 0; i <= 288; ++i) {
    miniTempWebGLIntBuffers[i] = miniTempWebGLIntBuffersStorage.subarray(0, i);
  }

  return {
    use,
    GL,
    getEmscriptenSupportedExtensions,
    UTF8ToString,
    stringToUTF8,
    lengthBytesUTF8,
    webglGetProgramUniformLocation,
    glActiveTexture: _glActiveTexture,
    glAttachShader: _glAttachShader,
    glBeginQuery: _glBeginQuery,
    glBeginTransformFeedback: _glBeginTransformFeedback,
    glBindAttribLocation: _glBindAttribLocation,
    glBindBuffer: _glBindBuffer,
    glBindBufferBase: _glBindBufferBase,
    glBindBufferRange: _glBindBufferRange,
    glBindRenderbuffer: _glBindRenderbuffer,
    glBindSampler: _glBindSampler,
    glBindTexture: _glBindTexture,
    glBindTransformFeedback: _glBindTransformFeedback,
    glBlendColor: _glBlendColor,
    glBlendEquation: _glBlendEquation,
    glBlendEquationSeparate: _glBlendEquationSeparate,
    glBlendFunc: _glBlendFunc,
    glBlendFuncSeparate: _glBlendFuncSeparate,
    glBlitFramebuffer: _glBlitFramebuffer,
    glBufferData: _glBufferData,
    glBufferSubData: _glBufferSubData,
    glCheckFramebufferStatus: _glCheckFramebufferStatus,
    glClear: _glClear,
    glClearBufferfi: _glClearBufferfi,
    glClearBufferfv: _glClearBufferfv,
    glClearBufferiv: _glClearBufferiv,
    glClearBufferuiv: _glClearBufferuiv,
    glClearColor: _glClearColor,
    glClearDepthf: _glClearDepthf,
    glClearStencil: _glClearStencil,
    glClientWaitSync: _glClientWaitSync,
    glColorMask: _glColorMask,
    glCompressedTexImage2D: _glCompressedTexImage2D,
    glCompressedTexImage3D: _glCompressedTexImage3D,
    glCompressedTexSubImage2D: _glCompressedTexSubImage2D,
    glCompressedTexSubImage3D: _glCompressedTexSubImage3D,
    glCopyBufferSubData: _glCopyBufferSubData,
    glCopyTexImage2D: _glCopyTexImage2D,
    glCopyTexSubImage2D: _glCopyTexSubImage2D,
    glCopyTexSubImage3D: _glCopyTexSubImage3D,
    glCullFace: _glCullFace,
    glDeleteBuffers: _glDeleteBuffers,
    glDeleteProgram: _glDeleteProgram,
    glDeleteQueries: _glDeleteQueries,
    glDeleteSamplers: _glDeleteSamplers,
    glDeleteShader: _glDeleteShader,
    glDeleteSync: _glDeleteSync,
    glDeleteTransformFeedbacks: _glDeleteTransformFeedbacks,
    glDepthFunc: _glDepthFunc,
    glDepthMask: _glDepthMask,
    glDepthRangef: _glDepthRangef,
    glDetachShader: _glDetachShader,
    glDisable: _glDisable,
    glDisableVertexAttribArray: _glDisableVertexAttribArray,
    glDrawArrays: _glDrawArrays,
    glDrawArraysInstanced: _glDrawArraysInstanced,
    glDrawElements: _glDrawElements,
    glDrawElementsInstanced: _glDrawElementsInstanced,
    glDrawRangeElements: _glDrawRangeElements,
    glEnable: _glEnable,
    glEnableVertexAttribArray: _glEnableVertexAttribArray,
    glEndQuery: _glEndQuery,
    glEndTransformFeedback: _glEndTransformFeedback,
    glFinish: _glFinish,
    glFlush: _glFlush,
    glFramebufferTexture2D: _glFramebufferTexture2D,
    glFramebufferTextureLayer: _glFramebufferTextureLayer,
    glFrontFace: _glFrontFace,
    glGenerateMipmap: _glGenerateMipmap,
    glGetActiveAttrib: _glGetActiveAttrib,
    glGetActiveUniform: _glGetActiveUniform,
    glGetActiveUniformBlockName: _glGetActiveUniformBlockName,
    glGetActiveUniformBlockiv: _glGetActiveUniformBlockiv,
    glGetActiveUniformsiv: _glGetActiveUniformsiv,
    glGetAttachedShaders: _glGetAttachedShaders,
    glGetAttribLocation: _glGetAttribLocation,
    glGetBooleanv: _glGetBooleanv,
    glGetBufferParameteri64v: _glGetBufferParameteri64v,
    glGetBufferParameteriv: _glGetBufferParameteriv,
    glGetError: _glGetError,
    glGetFloatv: _glGetFloatv,
    glGetFragDataLocation: _glGetFragDataLocation,
    glGetFramebufferAttachmentParameteriv: _glGetFramebufferAttachmentParameteriv,
    glGetInteger64i_v: _glGetInteger64i_v,
    glGetInteger64v: _glGetInteger64v,
    glGetIntegeri_v: _glGetIntegeri_v,
    glGetIntegerv: _glGetIntegerv,
    glGetInternalformativ: _glGetInternalformativ,
    glGetProgramInfoLog: _glGetProgramInfoLog,
    glGetProgramiv: _glGetProgramiv,
    glGetQueryObjectuiv: _glGetQueryObjectuiv,
    glGetQueryiv: _glGetQueryiv,
    glGetRenderbufferParameteriv: _glGetRenderbufferParameteriv,
    glGetSamplerParameterfv: _glGetSamplerParameterfv,
    glGetSamplerParameteriv: _glGetSamplerParameteriv,
    glGetShaderInfoLog: _glGetShaderInfoLog,
    glGetShaderPrecisionFormat: _glGetShaderPrecisionFormat,
    glGetString: _glGetString,
    glGetStringi: _glGetStringi,
    glGetTexParameterfv: _glGetTexParameterfv,
    glGetTexParameteriv: _glGetTexParameteriv,
    glGetTransformFeedbackVarying: _glGetTransformFeedbackVarying,
    glGetUniformBlockIndex: _glGetUniformBlockIndex,
    glGetUniformLocation: _glGetUniformLocation,
    glGetVertexAttribIiv: _glGetVertexAttribIiv,
    glGetVertexAttribIuiv: _glGetVertexAttribIuiv,
    glGetVertexAttribfv: _glGetVertexAttribfv,
    glGetVertexAttribiv: _glGetVertexAttribiv,
    glHint: _glHint,
    glInvalidateSubFramebuffer: _glInvalidateSubFramebuffer,
    glIsBuffer: _glIsBuffer,
    glIsEnabled: _glIsEnabled,
    glIsFramebuffer: _glIsFramebuffer,
    glIsProgram: _glIsProgram,
    glIsQuery: _glIsQuery,
    glIsRenderbuffer: _glIsRenderbuffer,
    glIsSampler: _glIsSampler,
    glIsShader: _glIsShader,
    glIsSync: _glIsSync,
    glIsTexture: _glIsTexture,
    glIsTransformFeedback: _glIsTransformFeedback,
    glIsVertexArray: _glIsVertexArray,
    glLineWidth: _glLineWidth,
    glPauseTransformFeedback: _glPauseTransformFeedback,
    glPixelStorei: _glPixelStorei,
    glPolygonOffset: _glPolygonOffset,
    glProgramParameteri: _glProgramParameteri,
    glReadPixels: _glReadPixels,
    glRenderbufferStorage: _glRenderbufferStorage,
    glRenderbufferStorageMultisample: _glRenderbufferStorageMultisample,
    glResumeTransformFeedback: _glResumeTransformFeedback,
    glSampleCoverage: _glSampleCoverage,
    glSamplerParameterf: _glSamplerParameterf,
    glSamplerParameterfv: _glSamplerParameterfv,
    glSamplerParameteri: _glSamplerParameteri,
    glSamplerParameteriv: _glSamplerParameteriv,
    glScissor: _glScissor,
    glStencilFunc: _glStencilFunc,
    glStencilFuncSeparate: _glStencilFuncSeparate,
    glStencilMask: _glStencilMask,
    glStencilMaskSeparate: _glStencilMaskSeparate,
    glStencilOp: _glStencilOp,
    glStencilOpSeparate: _glStencilOpSeparate,
    glTexImage2D: _glTexImage2D,
    glTexImage3D: _glTexImage3D,
    glTexParameterf: _glTexParameterf,
    glTexParameterfv: _glTexParameterfv,
    glTexParameteri: _glTexParameteri,
    glTexParameteriv: _glTexParameteriv,
    glTexStorage2D: _glTexStorage2D,
    glTexStorage3D: _glTexStorage3D,
    glTexSubImage2D: _glTexSubImage2D,
    glTexSubImage3D: _glTexSubImage3D,
    glUniform1f: _glUniform1f,
    glUniform1fv: _glUniform1fv,
    glUniform1i: _glUniform1i,
    glUniform1iv: _glUniform1iv,
    glUniform1ui: _glUniform1ui,
    glUniform1uiv: _glUniform1uiv,
    glUniform2f: _glUniform2f,
    glUniform2fv: _glUniform2fv,
    glUniform2i: _glUniform2i,
    glUniform2iv: _glUniform2iv,
    glUniform2ui: _glUniform2ui,
    glUniform2uiv: _glUniform2uiv,
    glUniform3f: _glUniform3f,
    glUniform3fv: _glUniform3fv,
    glUniform3i: _glUniform3i,
    glUniform3iv: _glUniform3iv,
    glUniform3ui: _glUniform3ui,
    glUniform3uiv: _glUniform3uiv,
    glUniform4f: _glUniform4f,
    glUniform4fv: _glUniform4fv,
    glUniform4i: _glUniform4i,
    glUniform4iv: _glUniform4iv,
    glUniform4ui: _glUniform4ui,
    glUniform4uiv: _glUniform4uiv,
    glUniformBlockBinding: _glUniformBlockBinding,
    glUniformMatrix2fv: _glUniformMatrix2fv,
    glUniformMatrix2x3fv: _glUniformMatrix2x3fv,
    glUniformMatrix2x4fv: _glUniformMatrix2x4fv,
    glUniformMatrix3fv: _glUniformMatrix3fv,
    glUniformMatrix3x2fv: _glUniformMatrix3x2fv,
    glUniformMatrix3x4fv: _glUniformMatrix3x4fv,
    glUniformMatrix4fv: _glUniformMatrix4fv,
    glUniformMatrix4x2fv: _glUniformMatrix4x2fv,
    glUniformMatrix4x3fv: _glUniformMatrix4x3fv,
    glUseProgram: _glUseProgram,
    glValidateProgram: _glValidateProgram,
    glVertexAttrib1f: _glVertexAttrib1f,
    glVertexAttrib1fv: _glVertexAttrib1fv,
    glVertexAttrib2f: _glVertexAttrib2f,
    glVertexAttrib2fv: _glVertexAttrib2fv,
    glVertexAttrib3f: _glVertexAttrib3f,
    glVertexAttrib3fv: _glVertexAttrib3fv,
    glVertexAttrib4f: _glVertexAttrib4f,
    glVertexAttrib4fv: _glVertexAttrib4fv,
    glVertexAttribDivisor: _glVertexAttribDivisor,
    glVertexAttribI4i: _glVertexAttribI4i,
    glVertexAttribI4iv: _glVertexAttribI4iv,
    glVertexAttribI4ui: _glVertexAttribI4ui,
    glVertexAttribI4uiv: _glVertexAttribI4uiv,
    glVertexAttribIPointer: _glVertexAttribIPointer,
    glVertexAttribPointer: _glVertexAttribPointer,
    glViewport: _glViewport,
    glWaitSync: _glWaitSync,
  };
}
