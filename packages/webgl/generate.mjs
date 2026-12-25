// Generates both ends of the GL stream from Khronos' gl.xml, so the guest's
// encoder and the host's decoder cannot disagree about a call's layout.
//
//   node generate.mjs gl.xml guest/encode.gen.h host/decode.gen.js
//
// Each command is one header word (opcode | length in words << 10), then one
// word per argument, then inline data. An argument is one of:
//   i  integer or enum     f  float     l  64-bit integer (two words)
//   p  data sent to the host: 0 for NULL, else its byte offset in the command
//   q  like p, but may also be an offset into a bound buffer object: a word
//      saying which, then the value
//   o  result written by the host: 0 for NULL, else 4 + its offset in the reply
// A call with a return value or an `o` argument is synchronous. The return
// value is the first word of the reply. The second says whether the context is
// lost, see gl_transport in guest/gl.h.
import { readFileSync, writeFileSync } from "node:fs";

const [xml_path, guest_path, host_path] = process.argv.slice(2);
const xml = readFileSync(xml_path, "utf8");

const IMAGE_2D = "image_size(width, height, 1, format, type, &gl->unpack)";
const IMAGE_3D = "image_size(width, height, depth, format, type, &gl->unpack)";

// Data sizes in bytes that gl.xml leaves as COMPSIZE or omits.
const SIZES = {
  "glBindAttribLocation.name": "strlen(name) + 1",
  "glGetAttribLocation.name": "strlen(name) + 1",
  "glGetUniformLocation.name": "strlen(name) + 1",
  "glGetFragDataLocation.name": "strlen(name) + 1",
  "glGetUniformBlockIndex.uniformBlockName": "strlen(uniformBlockName) + 1",
  "glReadPixels.pixels": "image_size(width, height, 1, format, type, &host_pack)",
  "glTexImage2D.pixels": IMAGE_2D,
  "glTexSubImage2D.pixels": IMAGE_2D,
  "glTexImage3D.pixels": IMAGE_3D,
  "glTexSubImage3D.pixels": IMAGE_3D,
  "glClearBufferiv.value": "clear_count(buffer) * 4",
  "glClearBufferuiv.value": "clear_count(buffer) * 4",
  "glClearBufferfv.value": "clear_count(buffer) * 4",
  "glGetActiveUniformsiv.params": "uniformCount * 4",
  "glGetActiveUniformBlockiv.params": "block_count(program, uniformBlockIndex, pname) * 4",
  "glGetInternalformativ.params": "count * 4",
  "glGetVertexAttribfv.params": "(pname == GL_CURRENT_VERTEX_ATTRIB ? 4 : 1) * 4",
  "glGetVertexAttribiv.params": "(pname == GL_CURRENT_VERTEX_ATTRIB ? 4 : 1) * 4",
  "glGetBooleanv.data": "get_count(pname)",
  "glGetFloatv.data": "get_count(pname) * 4",
  "glGetIntegerv.data": "get_count(pname) * 4",
  "glGetInteger64v.data": "get_count(pname) * 8",
  "glGetIntegeri_v.data": "4",
  "glGetInteger64i_v.data": "8",
  "glGetBufferParameteri64v.params": "8",
};

// Offsets into a bound buffer, never pointers, once guest/gles.c has moved
// client-side arrays into buffers.
const OFFSETS = /^gl(Draw(Range)?Elements(Instanced)?\.indices|VertexAttribI?Pointer\.pointer)$/;
// Pointers that a bound pixel buffer turns into offsets.
const EITHER = /^gl((Compressed)?Tex(Sub)?Image[23]D\.(pixels|data))$/;

// Written by hand in guest/gles.c, with no command of their own.
const GUEST_ONLY = new Set([
  "glGetString", "glGetStringi", "glShaderSource", "glMapBufferRange", "glUnmapBuffer",
  "glFlushMappedBufferRange", "glGetBufferPointerv", "glGetVertexAttribPointerv",
  "glShaderBinary", "glProgramBinary", "glGetProgramBinary", "glReleaseShaderCompiler",
  "glTransformFeedbackVaryings", "glGetUniformIndices", "glGetUniformfv", "glGetUniformiv",
  "glGetUniformuiv", "glCreateShader", "glCreateProgram", "glFenceSync", "glGetSynciv",
]);
// Commands whose public entry point in guest/gles.c wraps the generated one.
const WRAPPED = new Set([
  "glBindBuffer", "glBindBufferBase", "glBindBufferRange", "glDeleteBuffers", "glPixelStorei",
  "glBindVertexArray", "glDeleteVertexArrays", "glEnableVertexAttribArray",
  "glDisableVertexAttribArray", "glVertexAttribPointer", "glVertexAttribIPointer",
  "glDrawArrays", "glDrawElements", "glDrawRangeElements", "glDrawArraysInstanced",
  "glDrawElementsInstanced", "glReadPixels", "glFinish", "glFlush", "glClientWaitSync",
  "glGetError", "glGetIntegerv", "glBufferData", "glBufferSubData", "glTexImage2D",
  "glTexImage3D", "glTexSubImage2D", "glTexSubImage3D",
]);
// Commands that are not GL calls. host/decode.js implements them.
const EXTRA = [
  ["void", "lgCreateShader", "GLenum type, GLuint id"],
  ["void", "lgCreateProgram", "GLuint id"],
  ["void", "lgFenceSync", "GLuint id"],
  ["void", "lgShaderSource", "GLuint shader, const GLchar *source", { source: "strlen(source) + 1" }],
  ["void", "lgTransformFeedbackVaryings",
    "GLuint program, GLenum bufferMode, GLsizei size, const GLchar *names", { names: "size" }],
  ["void", "lgGetString", "GLenum name, GLsizei size, GLchar *string", { string: "size" }],
  ["void", "lgGetStringi", "GLenum name, GLuint index, GLsizei size, GLchar *string", { string: "size" }],
  ["void", "lgGetBufferSubData", "GLenum target, GLintptr offset, GLsizeiptr size, void *data",
    { data: "size" }],
  ["void", "lgReadPixelsToBuffer",
    "GLint x, GLint y, GLsizei width, GLsizei height, GLenum format, GLenum type, GLuint offset"],
  ["GLuint", "lgGetUniform", "GLuint program, GLint location, GLenum type, void *params",
    { params: "64" }],
  ["GLuint", "lgSync", ""],
  ["void", "lgSurface", "GLuint id, GLsizei width, GLsizei height"],
  ["void", "lgDestroySurface", "GLuint id"],
  ["void", "lgMakeCurrent", "GLuint surface"],
  ["void", "lgSwap", "GLuint surface, GLuint resource"],
  ["void", "lgImageTexture", "GLenum target, GLuint resource"],
  ["void", "lgImageRenderbuffer", "GLuint resource"],
];

function parse_param(text, len) {
  const [, type, name] = /^(.*?)(\w+)$/s.exec(text.replace(/\s+/g, " ").trim());
  return { type: type.trim(), name, len };
}

function registry() {
  const commands = new Map();
  for (const [, body] of xml.matchAll(/<command>\s*(<proto[\s\S]*?)<\/command>/g)) {
    const plain = (s) => s.replace(/<[^>]*>/g, "");
    const proto = parse_param(plain(/<proto[^>]*>([\s\S]*?)<\/proto>/.exec(body)[1]));
    const params = [...body.matchAll(/<param([^>]*)>([\s\S]*?)<\/param>/g)].map(([, attrs, text]) =>
      parse_param(plain(text), / len="([^"]*)"/.exec(attrs)?.[1]),
    );
    commands.set(proto.name, { name: proto.name, ret: proto.type, params });
  }
  const names = new Set();
  for (const version of ["2.0", "3.0"]) {
    const feature = new RegExp(`<feature api="gles2"[^>]*number="${version}"[\\s\\S]*?</feature>`);
    for (const [, name] of feature.exec(xml)[0].matchAll(/<command name="(\w+)"/g)) names.add(name);
  }
  return [...names].map((name) => commands.get(name));
}

const element_size = (type) => {
  if (/void|GLchar|GLubyte|GLboolean/.test(type)) return 1;
  return /64/.test(type) ? 8 : 4;
};

function classify(command) {
  const args = command.params.map((param) => {
    const key = `${command.name}.${param.name}`;
    if (!param.type.includes("*")) {
      if (/GLu?int64/.test(param.type)) return { ...param, kind: "l" };
      return { ...param, kind: /GLfloat/.test(param.type) ? "f" : "i" };
    }
    if (OFFSETS.test(key)) return { ...param, kind: "i" };
    let size = command.sizes?.[param.name] ?? SIZES[key];
    if (!size) {
      if (param.len === "COMPSIZE(pname)") size = "4";
      else if (param.len && !param.len.includes("COMPSIZE"))
        size = `(${param.len}) * ${element_size(param.type)}`;
      else throw new Error(`no size for ${key} (len=${param.len})`);
    }
    // Names are allocated by the guest, so glGen* sends them like glDelete*.
    const input = param.type.startsWith("const") || /^glGen[A-Z]\w+s$/.test(command.name);
    if (EITHER.test(key)) return { ...param, size, kind: "q" };
    return { ...param, size, kind: input ? "p" : "o" };
  });
  const sync = command.ret !== "void" || args.some(({ kind }) => kind === "o");
  return { ...command, args, sync };
}

const commands = [
  ...registry().filter(({ name }) => !GUEST_ONLY.has(name)),
  ...EXTRA.map(([ret, name, params, sizes]) => ({
    ret, name, sizes,
    params: params ? params.split(",").map((param) => parse_param(param)) : [],
  })),
].map((command, index) => ({ ...classify(command), opcode: index + 1 }));

function guest_encoder({ name, ret, args, sync, opcode, params }) {
  const wrapped = WRAPPED.has(name) || name.startsWith("lg");
  const linkage = wrapped ? "static inline " : "GL_APICALL ";
  const calling = wrapped ? "" : "GL_APIENTRY ";
  const symbol = wrapped ? `enc_${name}` : name;
  const declaration = params.map(({ type, name }) => `${type} ${name}`.replace("* ", "*")).join(", ");
  const lines = [`${linkage}${ret} ${calling}${symbol}(${declaration || "void"})\n{`];
  const data = args.filter(({ kind }) => kind === "p" || kind === "q");
  const outs = args.filter(({ kind }) => kind === "o");
  const generate = /^glGen[A-Z]\w+s$/.test(name);
  if (data.some(({ kind }) => kind === "q") || args.some(({ size }) => size?.includes("gl->")))
    lines.push("\tstruct gl_context *gl = gl_current();");
  if (generate) lines.push(`\tgl_new_names(${args[0].name}, ${args[1].name});`);
  for (const { name, size, kind } of data) {
    const inline = kind === "q" ? `${name} && !gl->unpack_buffer` : name;
    lines.push(`\tuint32_t ${name}_size = ${inline} ? ${size} : 0;`);
  }
  for (const { name, size } of outs) lines.push(`\tuint32_t ${name}_size = ${name} ? ${size} : 0;`);
  const width = { i: 1, f: 1, l: 2, p: 1, q: 2, o: 1 };
  const words = 1 + args.reduce((total, { kind }) => total + width[kind], 0);
  const total = [`${words * 4}`, ...data.map(({ name }) => `ALIGN4(${name}_size)`)].join(" + ");
  // WebGL cannot take a compressed image in pieces, so its size has a limit.
  if (name.startsWith("glCompressed"))
    lines.push(`\tif (${total} > MAX_COMMAND)\n\t\treturn gl_error(GL_OUT_OF_MEMORY);`);
  lines.push(`\tuint32_t *cmd = gl_command(${opcode}, ${total});`);
  if (data.length) lines.push(`\tuint32_t at = ${words * 4};`);
  if (outs.length) lines.push("\tuint32_t out = 4;");
  let word = 1;
  for (const { name, kind } of args) {
    if (kind === "i") lines.push(`\tcmd[${word}] = (uint32_t)${name};`);
    if (kind === "f") lines.push(`\tcmd[${word}] = float_bits(${name});`);
    if (kind === "l") lines.push(`\tcmd[${word}] = (uint32_t)${name};`,
      `\tcmd[${word + 1}] = (uint32_t)((uint64_t)${name} >> 32);`);
    if (kind === "p") lines.push(`\tcmd[${word}] = gl_data(cmd, &at, ${name}, ${name}_size);`);
    if (kind === "q") lines.push(`\tcmd[${word}] = ${name} && !gl->unpack_buffer;`,
      `\tcmd[${word + 1}] = cmd[${word}] ? gl_data(cmd, &at, ${name}, ${name}_size) : (uint32_t)${name};`);
    if (kind === "o") lines.push(`\tcmd[${word}] = ${name} ? out : 0;`,
      `\tout += ALIGN8(${name}_size);`);
    word += width[kind];
  }
  if (words === 1) lines.push("\t(void)cmd;");
  if (sync) {
    lines.push(`\tconst uint8_t *reply = gl_sync(${outs.length ? "out" : "4"} + 4);`);
    if (outs.length) lines.push("\tout = 4;");
    for (const { name } of outs)
      lines.push(`\tif (${name}) memcpy(${name}, reply + 4 + out, ${name}_size);`,
        `\tout += ALIGN8(${name}_size);`);
    if (ret !== "void") lines.push(`\treturn (${ret})*(const uint32_t *)reply;`);
  }
  lines.push("}");
  return lines.join("\n");
}

// Commands whose state host/lowland-gl.js replays when switching clients.
const STATE = new Set(
  readFileSync(new URL("host/lowland-gl.js", import.meta.url), "utf8")
    .match(/const STATE_KEYS = \{([\s\S]*?)\n\};/)[1].match(/gl\w+(?=:)/g),
);

function host_case({ name, ret, args, opcode }) {
  let word = 1;
  const at = () => `(p + ${word++})`;
  const values = args.map(({ kind }) => {
    if (kind === "i") return `HEAP32[${at()}]`;
    if (kind === "f") return `HEAPF32[${at()}]`;
    if (kind === "l") return `u64(HEAPU32[${at()}], HEAPU32[${at()}])`;
    if (kind === "p") return `pointer(p, HEAP32[${at()}])`;
    if (kind === "q") return `(HEAP32[${at()}] ? p * 4 : 0) + HEAP32[${at()}]`;
    return `out(reply, HEAP32[${at()}])`;
  });
  // OpenGL ES 2 extensions pass unsized formats, which WebGL2 wants sized.
  if (name === "glTexImage2D") values[2] = `lib.sized(${values[2]}, ${values[6]}, ${values[7]})`;
  const before = /^(glBindTexture|glTexParameter\w+|lgImageTexture)$/.test(name) ? "lib.target(p); "
    : /^glTex(Sub)?Image2D$/.test(name) ? "lib.bgra(p, header >>> 10); " : "";
  const call = `lib.${name}(${values.join(", ")})`;
  const body = ret === "void" ? `${call};` : `HEAP32[reply >> 2] = ${call};`;
  return `      case ${opcode}: ${before}${body}${STATE.has(name) ? ` if (record) lib.record("${name}", p, header >>> 10);` : ""} break;`;
}

writeFileSync(guest_path, [
  "/* Generated by generate.mjs. */",
  `enum { OP_lgSync = ${commands.find(({ name }) => name === "lgSync").opcode} };`,
  ...commands.map(guest_encoder),
  "",
].join("\n\n"));

// For eglGetProcAddress, next to the encoder. Leaves out what the guest lacks.
const MISSING = new Set([
  "glShaderBinary", "glProgramBinary", "glGetProgramBinary", "glGetUniformIndices", "glGetSynciv",
]);
writeFileSync(guest_path.replace("encode", "procs"),
  registry().filter(({ name }) => !MISSING.has(name))
    .map(({ name }) => `{ "${name}", (void *)${name} },\n`).join(""));

writeFileSync(host_path, `// Generated by generate.mjs.
const pointer = (p, offset) => (offset ? p * 4 + offset : 0);
const out = (reply, offset) => (offset ? reply + 4 + offset : 0);
const u64 = (low, high) => BigInt.asIntN(64, (BigInt(high) << 32n) | BigInt(low));

// Runs the commands in words [p, end) of the heap with \`lib\`'s functions.
// Results go to \`reply\`, a byte address. Returns the number of commands run.
// \`record\` remembers those that set state.
export default function decode(lib, { HEAP32, HEAPU32, HEAPF32 }, p, end, reply, record) {
  let count = 0;
  while (p < end) try {
    for (; p < end; count++) {
      const header = HEAPU32[p];
      if (header < 1024 || p + (header >>> 10) > end) throw new RangeError("truncated GL command");
      switch (header & 1023) {
${commands.map(host_case).join("\n")}
      default: throw new RangeError(\`unknown GL command \${header & 1023}\`);
      }
      p += header >>> 10;
    }
  } catch (error) {
    // WebGL throws when given an object of the wrong kind or none.
    if (!(error instanceof TypeError)) throw error;
    lib.GL.recordError(0x0502);
    p += HEAPU32[p] >>> 10;
  }
  return count;
}
`);
console.log(`${commands.length} commands, ${commands.filter(({ sync }) => sync).length} synchronous`);
