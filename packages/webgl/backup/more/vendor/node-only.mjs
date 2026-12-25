// Runs only Emscripten's JS preprocessor: no LLVM, Binaryen or Python.
import { writeFileSync } from "node:fs";
writeFileSync("/tmp/settings.json", JSON.stringify({
  JS_LIBRARIES: ["/home/user/workspace/repo/packages/webgl/host/decode.gen.js", "/home/user/workspace/repo/packages/webgl/host/lowland-gl.js"],
  DEFAULT_LIBRARY_FUNCS_TO_INCLUDE: ["$lg", "$lg_decode"], INCLUDE_FULL_LIBRARY: 0, ASSERTIONS: 0,
  WASM_EXPORTS: ["malloc", "memory"], SIDE_MODULE_IMPORTS: [], ALL_INCOMING_MODULE_JS_API: [],
  MIN_WEBGL_VERSION: 2, MAX_WEBGL_VERSION: 2, GL_ENABLE_GET_PROC_ADDRESS: 0, GL_SUPPORT_AUTOMATIC_ENABLE_EXTENSIONS: 1,
  ENVIRONMENT: ["web", "worker"], EXPORT_ES6: 1, MODULARIZE: 1, INITIAL_MEMORY: 64 << 20, WASM_BIGINT: 1, WARN_ON_UNDEFINED_SYMBOLS: 1,
  INITIAL_HEAP: 32 << 20, STACK_SIZE: 65536,
}));
