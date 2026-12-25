/* -----------------------------------------------------------------------
   linux.c - wasm32 Linux Foreign Function Interface

   Permission is hereby granted, free of charge, to any person obtaining
   a copy of this software and associated documentation files (the
   ``Software''), to deal in the Software without restriction, including
   without limitation the rights to use, copy, modify, merge, publish,
   distribute, sublicense, and/or sell copies of the Software, and to
   permit persons to whom the Software is furnished to do so, subject to
   the following conditions:

   The above copyright notice and this permission notice shall be included
   in all copies or substantial portions of the Software.

   THE SOFTWARE IS PROVIDED ``AS IS'', WITHOUT WARRANTY OF ANY KIND,
   EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
   NONINFRINGEMENT.  IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
   HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
   WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
   DEALINGS IN THE SOFTWARE.
   ----------------------------------------------------------------------- */

/* A wasm function is called with exactly the signature it was compiled for,
   and names that signature when it is compiled.  So what depends on the
   signature is generated, as a wasm module with one function, and tmap() puts
   that function in a slot of the function table, where its slot is a pointer
   to it.  There are two kinds, and C does the rest for both:

     call      Loads the arguments from a frame, calls a function, and
               stores its result in the frame.  There is one per signature,
               and one more if a function turns out to have another one.
     closure   Has the signature itself.  Stores its arguments in a frame,
               calls closure_inner(), and loads the result from the frame.

   Every closure has a slot of its own, but closures of one signature share the
   bytes of their module: tmap() gives each its data.

   A frame has the arguments in order, each aligned to its size and at least 8
   bytes.  The result takes the place of the first.  */

#include <ffi.h>
#include <ffi_common.h>

#include <pthread.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/tmap.h>

#define VARARGS_FLAG 1

/* What engines accept.  */
#define MAX_PARAMS 1000

/* On other machines a function may ignore arguments, or have a few that it
   isn't given, and a result may be ignored, or missing.  Callers of ffi_call
   count on that: GLib's signals, say, and Python's ctypes, where every
   function returns an int until told otherwise.  This is how many arguments
   may be ignored, and missing.  */
#define MAX_IGNORED 16
#define MAX_MISSING 2

/* How a value is passed.  */
enum passed {
  PASS_I32,
  PASS_I64,
  PASS_F32,
  PASS_F64,
  PASS_I64_PAIR,
  PASS_IN_MEMORY,	/* as a pointer to a copy */
  PASS_NOTHING
};

/* Returns 0 if FN has another signature.  */
typedef int call_fn(void (*fn)(void), void *frame);

struct ffi_wasm_signature {
  struct ffi_wasm_signature *next;
  call_fn *call;
  call_fn *call_similar;	/* or NULL until it is needed */
  void *closure;	/* the module */
  size_t closure_size;
  int frame_size;
  unsigned nparams;
  unsigned nvalues;	/* a pair is two */
  uint8_t passed[];	/* the result and the parameters, with pointers as the
			   integers they are */
};

/* The slot of a closure, and where the function in it finds the closure.  */
struct closure_slot {
  ffi_closure *closure;
  tmap_slot code;
  const struct ffi_wasm_signature *signature;	/* of its function, or NULL */
  struct closure_slot *next;	/* if it is free */
};

/* This is also held while tmap() waits for every thread to have the new code,
   which one gets as it leaves the kernel.  A thread that only made closures in
   slots that it has would never go there, but now this lock sends it.  */
static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static struct ffi_wasm_signature *signatures[64];
static struct closure_slot *free_slots;

/* A struct with one member is passed as that member, unless it has padding.  */
static ffi_type *unwrap(ffi_type *type) {
  ffi_type *inner = type;

  while (inner->type == FFI_TYPE_STRUCT && inner->elements[0]
	 && !inner->elements[1] && inner->elements[0]->size == inner->size)
    inner = inner->elements[0];
  return inner->type == FFI_TYPE_STRUCT ? type : inner;
}

/* TYPE is unwrapped.  */
static enum passed classify(const ffi_type *type) {
  switch (type->type) {
  case FFI_TYPE_VOID:
    return PASS_NOTHING;
  case FFI_TYPE_UINT64:
  case FFI_TYPE_SINT64:
    return PASS_I64;
  case FFI_TYPE_FLOAT:
    return PASS_F32;
  case FFI_TYPE_DOUBLE:
    return PASS_F64;
  case FFI_TYPE_LONGDOUBLE:
  case FFI_TYPE_UINT128:
  case FFI_TYPE_SINT128:
    return PASS_I64_PAIR;
  case FFI_TYPE_STRUCT:
  case FFI_TYPE_COMPLEX:
    return PASS_IN_MEMORY;
  default:
    return PASS_I32;
  }
}

/* Whether the caller says where to put the result, in a first parameter.  */
static int returns_in_memory(enum passed result) {
  return result == PASS_I64_PAIR || result == PASS_IN_MEMORY;
}

/* The next argument in a frame, which goes at *AT.  */
static void *next_in_frame(char **at, enum passed passed) {
  size_t size = passed == PASS_I64_PAIR ? 16 : 8;
  char *arg = (char *) FFI_ALIGN(*at, size);

  *at = arg + size;
  return arg;
}

/* The same for the variable arguments, which are elsewhere.  */
static void *next_variable(char **at, enum passed passed) {
  size_t size = passed == PASS_I64_PAIR ? 16
    : passed == PASS_I64 || passed == PASS_F64 ? 8 : 4;
  char *arg = (char *) FFI_ALIGN(*at, size);

  *at = arg + size;
  return arg;
}

/* Copies a scalar, and extends an integer to 32 bits.  */
static void copy_extended(void *to, const void *from, const ffi_type *type) {
  switch (type->type) {
  case FFI_TYPE_UINT8:
    *(uint32_t *) to = *(const uint8_t *) from;
    break;
  case FFI_TYPE_SINT8:
    *(int32_t *) to = *(const int8_t *) from;
    break;
  case FFI_TYPE_UINT16:
    *(uint32_t *) to = *(const uint16_t *) from;
    break;
  case FFI_TYPE_SINT16:
    *(int32_t *) to = *(const int16_t *) from;
    break;
  default:
    memcpy(to, from, type->size);
  }
}

static void closure_inner(struct closure_slot *slot, char *frame);

/* In stack.S.  */
void *ffi_wasm_move_stack(ptrdiff_t bytes) FFI_HIDDEN;

/* ---- Modules ---------------------------------------------------------- */

/* This writes

     (module
       (type $signature (func (param ...) (result ...)))
       (type $closure_inner (func (param i32 i32)))
       (type $move_stack (func (param i32) (result i32)))
       (type $call (func (param i32 i32) (result i32)))
       (import "env" "memory" (memory 0 65536 shared))
       (import "env" "__indirect_function_table" (table 0 funcref))
       (import "env" "__table_base" (global $table_base i32))
       (import "env" "__memory_base" (global $memory_base i32))
       (func $function ...)
       (elem (global.get $table_base) func $function))

   where a call is

       (func $function (param $fn i32) (param $frame i32) (result i32)
         (if (ref.test (ref $signature) (table.get (local.get $fn)))
           (then
             (i32.store (local.get $frame)
               (call_indirect (type $signature)
                 (i32.load offset=0 (local.get $frame)) ...
                 (local.get $fn)))
             (return (i32.const 1))))
         ...
         (i32.const 0))

   with more of the same for similar signatures, each a type of its own,
   and a closure is

       (func $function (type $signature) (local $frame i32)
         (local.set $frame
           (call_indirect (type $move_stack)
             (i32.const -SIZE) (i32.const FFI_WASM_MOVE_STACK)))
         (i32.store offset=0 (local.get $frame) (local.get 0)) ...
         (call_indirect (type $closure_inner)
           (global.get $memory_base) (local.get $frame)
           (i32.const CLOSURE_INNER))
         (i32.load (local.get $frame))
         (call_indirect (type $move_stack)
           (i32.const SIZE) (i32.const FFI_WASM_MOVE_STACK))
         (drop))  */

enum { SECTION_TYPE = 1, SECTION_IMPORT = 2, SECTION_FUNCTION = 3,
       SECTION_ELEMENT = 9, SECTION_CODE = 10 };

/* A module's function is a closure if its type is TYPE_SIGNATURE.  */
enum { TYPE_SIGNATURE, TYPE_CLOSURE_INNER, TYPE_MOVE_STACK, TYPE_CALL,
       TYPE_SIMILAR };

enum { TABLE_BASE, MEMORY_BASE };

enum { OP_IF = 0x04, OP_END = 0x0b, OP_RETURN = 0x0f, OP_CALL_INDIRECT = 0x11,
       OP_DROP = 0x1a, OP_LOCAL_GET = 0x20, OP_LOCAL_SET = 0x21,
       OP_GLOBAL_GET = 0x23, OP_TABLE_GET = 0x25, OP_I32_CONST = 0x41,
       OP_GC = 0xfb, OP_GC_REF_TEST = 0x14 };

#define FUNC 0x60
#define FUNCREF 0x70
#define NO_RESULT 0x40

/* Indexed by enum passed.  */
static const struct { uint8_t type, load, store, align; } wasm_types[] = {
  { 0x7f, 0x28, 0x36, 2 },
  { 0x7e, 0x29, 0x37, 3 },
  { 0x7d, 0x2a, 0x38, 2 },
  { 0x7c, 0x2b, 0x39, 3 },
  { 0x7e, 0x29, 0x37, 3 },	/* each half of a pair */
};

#define I32 wasm_types[PASS_I32].type

#define PUT(p, ...)							\
  put(p, (const uint8_t[]) { __VA_ARGS__ },				\
      sizeof((const uint8_t[]) { __VA_ARGS__ }))

static uint8_t *put(uint8_t *p, const void *bytes, size_t n) {
  return (uint8_t *) memcpy(p, bytes, n) + n;
}

static uint8_t *put_unsigned(uint8_t *p, uint32_t n) {
  for (; n >= 0x80; n >>= 7)
    *p++ = n | 0x80;
  *p++ = n;
  return p;
}

static uint8_t *put_signed(uint8_t *p, int32_t n) {
  for (; n < -0x40 || n >= 0x40; n >>= 7)
    *p++ = n | 0x80;
  *p++ = n & 0x7f;
  return p;
}

static uint8_t *put_const(uint8_t *p, int32_t n) {
  *p++ = OP_I32_CONST;
  return put_signed(p, n);
}

/* A length goes before what it is the length of, in the most bytes that it can
   take.  Returns where that starts.  */
#define LENGTH_SIZE 5

static void set_length(uint8_t *start, const uint8_t *end) {
  uint32_t n = end - start;

  for (int i = LENGTH_SIZE; i > 1; i--, n >>= 7)
    start[-i] = n | 0x80;
  start[-1] = n;
}

static uint8_t *put_section(uint8_t *p, int id) {
  *p = id;
  return p + 1 + LENGTH_SIZE;
}

static uint8_t *put_import(uint8_t *p, const char *name) {
  size_t length = strlen(name);

  p = PUT(p, 3, 'e', 'n', 'v', length);
  return put(p, name, length);
}

/* How many wasm values PASSED is.  */
static unsigned count_values(enum passed passed) {
  return passed == PASS_NOTHING ? 0 : passed == PASS_I64_PAIR ? 2 : 1;
}

/* Loads a value from the frame at LOCAL, or stores the one on the stack.  */
static uint8_t *put_load(uint8_t *p, enum passed type, unsigned local,
			 size_t offset) {
  *p++ = OP_LOCAL_GET;
  p = put_unsigned(p, local);
  p = PUT(p, wasm_types[type].load, wasm_types[type].align);
  return put_unsigned(p, offset);
}

static uint8_t *put_store(uint8_t *p, enum passed type, size_t offset) {
  p = PUT(p, wasm_types[type].store, wasm_types[type].align);
  return put_unsigned(p, offset);
}

/* A signature that a function may have where S is called: with the first
   NPARAMS of its parameters, or with integers after them.  */
struct similar {
  enum passed result;
  unsigned nparams;
};

/* Writes the similar signatures to SIMILAR, the same one first, and returns how
   many there are.  */
#define MAX_SIMILAR (1 + (MAX_IGNORED + 1 + MAX_MISSING) * (PASS_F64 + 2))

static unsigned find_similar(const struct ffi_wasm_signature *s,
			     struct similar *similar) {
  unsigned most = s->nparams + MAX_MISSING, count = 1;
  unsigned least = s->nparams > MAX_IGNORED ? s->nparams - MAX_IGNORED : 0;

  similar[0] = (struct similar) { s->passed[0], s->nparams };
  if (s->nvalues + MAX_MISSING > MAX_PARAMS)
    most = s->nparams;
  for (unsigned nparams = least; nparams <= most; nparams++) {
    similar[count++] = (struct similar) { PASS_NOTHING, nparams };
    if (s->passed[0] != PASS_NOTHING)
      similar[count++] = (struct similar) { s->passed[0], nparams };
    else
      for (enum passed result = PASS_I32; result <= PASS_F64; result++)
	similar[count++] = (struct similar) { result, nparams };
  }
  return count;
}

static enum passed get_param(const struct ffi_wasm_signature *s, unsigned i) {
  return i <= s->nparams ? s->passed[i] : PASS_I32;
}

static uint8_t *put_type(uint8_t *p, const struct ffi_wasm_signature *s,
			 struct similar similar) {
  unsigned nvalues = 0;

  for (unsigned i = 1; i <= similar.nparams; i++)
    nvalues += count_values(get_param(s, i));
  *p++ = FUNC;
  p = put_unsigned(p, nvalues);
  for (unsigned i = 1; i <= similar.nparams; i++)
    for (unsigned j = 0; j < count_values(get_param(s, i)); j++)
      *p++ = wasm_types[get_param(s, i)].type;
  *p++ = count_values(similar.result);
  if (similar.result != PASS_NOTHING)
    *p++ = wasm_types[similar.result].type;
  return p;
}

/* Calls the function if it has this signature, which is TYPE.  */
static uint8_t *put_call(uint8_t *p, const struct ffi_wasm_signature *s,
			 struct similar similar, unsigned type) {
  enum { FN, FRAME };
  char *at = NULL;

  p = PUT(p, OP_LOCAL_GET, FN, OP_TABLE_GET, 0, OP_GC, OP_GC_REF_TEST);
  p = put_signed(p, type);	/* a negative one is built in */
  p = PUT(p, OP_IF, NO_RESULT);
  if (similar.result != PASS_NOTHING)
    p = PUT(p, OP_LOCAL_GET, FRAME);
  for (unsigned i = 1; i <= similar.nparams; i++) {
    enum passed param = get_param(s, i);
    size_t offset = (size_t) next_in_frame(&at, param);

    for (unsigned j = 0; j < count_values(param); j++)
      p = put_load(p, param, FRAME, offset + 8 * j);
  }
  p = PUT(p, OP_LOCAL_GET, FN, OP_CALL_INDIRECT);
  p = put_unsigned(p, type);
  *p++ = 0;
  if (similar.result != PASS_NOTHING)
    p = put_store(p, similar.result, 0);
  p = put_const(p, 1);
  return PUT(p, OP_RETURN, OP_END);
}

static uint8_t *put_move_stack(uint8_t *p, int32_t bytes) {
  p = put_const(p, bytes);
  p = put_const(p, (intptr_t) ffi_wasm_move_stack);
  return PUT(p, OP_CALL_INDIRECT, TYPE_MOVE_STACK, 0);
}

static uint8_t *put_closure_body(uint8_t *p,
				 const struct ffi_wasm_signature *s) {
  enum passed result = s->passed[0];
  unsigned local = 0, frame = s->nvalues;
  char *at = NULL;

  p = PUT(p, 1, 1, I32);
  p = put_move_stack(p, -s->frame_size);
  *p++ = OP_LOCAL_SET;
  p = put_unsigned(p, frame);

  for (unsigned i = 1; i <= s->nparams; i++) {
    size_t offset = (size_t) next_in_frame(&at, s->passed[i]);

    for (unsigned j = 0; j < count_values(s->passed[i]); j++) {
      *p++ = OP_LOCAL_GET;
      p = put_unsigned(p, frame);
      *p++ = OP_LOCAL_GET;
      p = put_unsigned(p, local++);
      p = put_store(p, s->passed[i], offset + 8 * j);
    }
  }

  p = PUT(p, OP_GLOBAL_GET, MEMORY_BASE, OP_LOCAL_GET);
  p = put_unsigned(p, frame);
  p = put_const(p, (intptr_t) closure_inner);
  p = PUT(p, OP_CALL_INDIRECT, TYPE_CLOSURE_INNER, 0);

  if (result != PASS_NOTHING)
    p = put_load(p, result, frame, 0);
  p = put_move_stack(p, s->frame_size);
  p = PUT(p, OP_DROP, OP_END);
  return p;
}

/* Makes a module with a function of TYPE, which knows the first NSIMILAR of
   SIMILAR if it is a call.  */
static uint8_t *make_module(const struct ffi_wasm_signature *s, int type,
			    const struct similar *similar, unsigned nsimilar,
			    size_t *size) {
  /* What a parameter adds is its type, twice if it is a pair, and the code to
     load or store it.  Around those are at most 40 bytes for each similar
     signature, and 256 for the rest.  */
  uint8_t *start = malloc(256 + nsimilar * (40 + 24 * (s->nparams
							+ MAX_MISSING)));
  uint8_t *p = start, *section, *body;

  if (!start)
    return NULL;
  p = PUT(p, 0, 'a', 's', 'm', 1, 0, 0, 0);

  p = section = put_section(p, SECTION_TYPE);
  p = put_unsigned(p, TYPE_SIMILAR + nsimilar - 1);
  p = put_type(p, s, similar[0]);
  p = PUT(p, FUNC, 2, I32, I32, 0);
  p = PUT(p, FUNC, 1, I32, 1, I32);
  p = PUT(p, FUNC, 2, I32, I32, 1, I32);
  for (unsigned i = 1; i < nsimilar; i++)
    p = put_type(p, s, similar[i]);
  set_length(section, p);

  p = section = put_section(p, SECTION_IMPORT);
  *p++ = 4;
  p = put_import(p, "memory");
  p = PUT(p, 2, 3, 0, 0x80, 0x80, 4);	/* shared, 0 to 65536 pages */
  p = put_import(p, "__indirect_function_table");
  p = PUT(p, 1, FUNCREF, 0, 0);
  p = put_import(p, "__table_base");
  p = PUT(p, 3, I32, 0);
  p = put_import(p, "__memory_base");
  p = PUT(p, 3, I32, 0);
  set_length(section, p);

  p = section = put_section(p, SECTION_FUNCTION);
  p = PUT(p, 1, type);
  set_length(section, p);

  p = section = put_section(p, SECTION_ELEMENT);
  p = PUT(p, 1, 0, OP_GLOBAL_GET, TABLE_BASE, OP_END, 1, 0);
  set_length(section, p);

  p = section = put_section(p, SECTION_CODE);
  *p++ = 1;
  p = body = p + LENGTH_SIZE;
  if (type == TYPE_SIGNATURE) {
    p = put_closure_body(p, s);
  } else {
    *p++ = 0;	/* no locals */
    for (unsigned i = 0; i < nsimilar; i++)
      p = put_call(p, s, similar[i],
		   i ? TYPE_SIMILAR + i - 1 : TYPE_SIGNATURE);
    p = put_const(p, 0);
    *p++ = OP_END;
  }
  set_length(body, p);
  set_length(section, p);
  *size = p - start;
  return start;
}

/* Maps a call, which knows the first NSIMILAR of SIMILAR.  */
static call_fn *map_call(const struct ffi_wasm_signature *s,
			 const struct similar *similar, unsigned nsimilar) {
  size_t size;
  uint8_t *module = make_module(s, TYPE_CALL, similar, nsimilar, &size);
  tmap_slot call;

  if (!module)
    return NULL;
  call = tmap(NULL, 1, 0, -1, (uintptr_t) module, size, NULL);
  free(module);
  return call == TMAP_FAILED ? NULL : (call_fn *) call;
}

/* ---- Signatures ------------------------------------------------------- */

static struct ffi_wasm_signature **bucket(const uint8_t *passed,
					  unsigned nparams) {
  uint32_t hash = 2166136261;

  for (unsigned i = 0; i <= nparams; i++)
    hash = (hash ^ passed[i]) * 16777619;
  return &signatures[hash % (sizeof(signatures) / sizeof(signatures[0]))];
}

/* Finds the signature, or makes it and its call.  Signatures stay.  */
static struct ffi_wasm_signature *get_signature(const uint8_t *passed,
						unsigned nparams,
						unsigned nvalues) {
  struct ffi_wasm_signature **head = bucket(passed, nparams), *s;
  struct similar same = { passed[0], nparams };
  char *at = NULL;	/* where the frame ends */

  pthread_mutex_lock(&lock);
  for (s = *head; s; s = s->next)
    if (s->nparams == nparams && !memcmp(s->passed, passed, nparams + 1))
      goto out;

  s = calloc(1, sizeof(*s) + nparams + 1);
  if (!s)
    goto out;
  memcpy(s->passed, passed, nparams + 1);
  s->nparams = nparams;
  s->nvalues = nvalues;
  for (unsigned i = 1; i <= nparams + MAX_MISSING; i++)
    next_in_frame(&at, get_param(s, i));
  s->frame_size = FFI_ALIGN(at, 16);

  s->closure = make_module(s, TYPE_SIGNATURE, &same, 1, &s->closure_size);
  s->call = map_call(s, &same, 1);
  if (s->closure && s->call) {
    s->next = *head;
    *head = s;
  } else {
    free(s->closure);
    free(s);
    s = NULL;
  }
out:
  pthread_mutex_unlock(&lock);
  return s;
}

static ffi_status prepare(ffi_cif *cif) {
  int variadic = cif->flags & VARARGS_FLAG;
  uint8_t passed[MAX_PARAMS + 3];
  unsigned nparams = 0, nvalues = 0;
  enum passed result = classify(unwrap(cif->rtype));

  if (cif->abi != FFI_WASM32)
    return FFI_BAD_ABI;
  if (cif->nfixedargs > MAX_PARAMS)
    return FFI_BAD_TYPEDEF;

  if (returns_in_memory(result)) {
    passed[0] = PASS_NOTHING;
    passed[++nparams] = PASS_I32;
  } else {
    passed[0] = result;
  }
  for (unsigned i = 0; i < cif->nfixedargs; i++) {
    enum passed arg = classify(unwrap(cif->arg_types[i]));

    passed[++nparams] = arg == PASS_IN_MEMORY ? PASS_I32 : arg;
  }
  if (variadic)
    passed[++nparams] = PASS_I32;
  for (unsigned i = 1; i <= nparams; i++)
    nvalues += count_values(passed[i]);
  if (nvalues > MAX_PARAMS)
    return FFI_BAD_TYPEDEF;

  cif->signature = get_signature(passed, nparams, nvalues);
  return cif->signature ? FFI_OK : FFI_BAD_TYPEDEF;
}

ffi_status FFI_HIDDEN ffi_prep_cif_machdep(ffi_cif *cif) {
  cif->nfixedargs = cif->nargs;
  return prepare(cif);
}

/* This is called instead of the other.  */
ffi_status FFI_HIDDEN
ffi_prep_cif_machdep_var(ffi_cif *cif, unsigned nfixedargs,
			 unsigned ntotalargs) {
  cif->flags |= VARARGS_FLAG;
  cif->nfixedargs = nfixedargs;
  return prepare(cif);
}

/* ---- Calls ------------------------------------------------------------ */

/* Calls FN though it has another signature.  */
static void call_similar(struct ffi_wasm_signature *s, void (*fn)(void),
			 void *frame) {
  struct similar similar[MAX_SIMILAR];
  call_fn *call;

  pthread_mutex_lock(&lock);
  if (!s->call_similar)
    s->call_similar = map_call(s, similar, find_similar(s, similar));
  call = s->call_similar;
  pthread_mutex_unlock(&lock);
  if (!call || !call(fn, frame))
    abort();
}

/* A copy of a struct, which its callee may change.  */
#define COPY(type, value)						\
  memcpy(__builtin_alloca_with_align((type)->size, 8 * 16), value,	\
	 (type)->size)

void ffi_call(ffi_cif *cif, void (*fn)(void), void *rvalue, void **avalue) {
  struct ffi_wasm_signature *s = cif->signature;
  char *frame = __builtin_alloca_with_align(s->frame_size, 8 * 16);
  char *at = frame, *variable = NULL;
  ffi_type *rtype = unwrap(cif->rtype);
  enum passed result = classify(rtype);

  if (returns_in_memory(result)) {
    if (!rvalue)
      rvalue = __builtin_alloca_with_align(rtype->size, 8 * 16);
    *(void **) next_in_frame(&at, PASS_I32) = rvalue;
  }

  for (unsigned i = 0; i < cif->nfixedargs; i++) {
    ffi_type *type = unwrap(cif->arg_types[i]);
    enum passed passed = classify(type);
    void *arg = next_in_frame(&at, passed);

    if (passed == PASS_IN_MEMORY)
      *(void **) arg = COPY(type, avalue[i]);
    else
      copy_extended(arg, avalue[i], type);
  }

  if (cif->flags & VARARGS_FLAG) {
    /* At most 16 bytes for each.  */
    variable = __builtin_alloca_with_align(16 * (cif->nargs - cif->nfixedargs)
					   + 16, 8 * 16);
    *(void **) next_in_frame(&at, PASS_I32) = variable;
  }
  for (unsigned i = cif->nfixedargs; i < cif->nargs; i++) {
    ffi_type *type = unwrap(cif->arg_types[i]);
    enum passed passed = classify(type);
    void *arg = next_variable(&variable, passed);

    if (passed == PASS_IN_MEMORY)
      *(void **) arg = COPY(type, avalue[i]);
    else
      copy_extended(arg, avalue[i], type);
  }

  /* Missing arguments are 0, not what the stack has there.  */
  memset(at, 0, frame + s->frame_size - at);
  if (!s->call(fn, frame))
    call_similar(s, fn, frame);

  if (!rvalue || result == PASS_NOTHING || returns_in_memory(result))
    return;
  /* A small integer is returned as an ffi_arg, but not one in a struct.  */
  if (cif->rtype->type == FFI_TYPE_STRUCT)
    memcpy(rvalue, frame, rtype->size);
  else
    copy_extended(rvalue, frame, rtype);
}

/* ---- Closures --------------------------------------------------------- */

static void closure_inner(struct closure_slot *slot, char *frame) {
  ffi_closure *closure = slot->closure;
  ffi_cif *cif = closure->cif;
  ffi_type *rtype = unwrap(cif->rtype);
  enum passed result = classify(rtype);
  void **avalue = __builtin_alloca(cif->nargs * sizeof(void *));
  char *at = frame, *variable = NULL;
  uint64_t value = 0;
  void *rvalue = &value;

  if (returns_in_memory(result))
    rvalue = *(void **) next_in_frame(&at, PASS_I32);
  for (unsigned i = 0; i < cif->nfixedargs; i++) {
    enum passed passed = classify(unwrap(cif->arg_types[i]));

    avalue[i] = next_in_frame(&at, passed);
    if (passed == PASS_IN_MEMORY)
      avalue[i] = *(void **) avalue[i];
  }
  if (cif->flags & VARARGS_FLAG)
    variable = *(char **) next_in_frame(&at, PASS_I32);
  for (unsigned i = cif->nfixedargs; i < cif->nargs; i++) {
    enum passed passed = classify(unwrap(cif->arg_types[i]));

    avalue[i] = next_variable(&variable, passed);
    if (passed == PASS_IN_MEMORY)
      avalue[i] = *(void **) avalue[i];
  }

  closure->fun(cif, rvalue, avalue, closure->user_data);

  if (result != PASS_NOTHING && !returns_in_memory(result))
    copy_extended(frame, rvalue, rtype);
}

/* Only ffi_prep_closure_loc() knows the signature, but the address of the
   closure has to be known here.  So a closure keeps its slot, and a slot keeps
   its function, which the next closure in it likely needs as well.  */
void *ffi_closure_alloc(size_t size, void **code) {
  ffi_closure *closure = malloc(size);
  struct closure_slot *slot;

  if (!closure)
    return NULL;

  pthread_mutex_lock(&lock);
  slot = free_slots;
  if (slot)
    free_slots = slot->next;
  pthread_mutex_unlock(&lock);

  if (!slot) {
    slot = malloc(sizeof(*slot));
    if (!slot)
      goto fail;
    slot->signature = NULL;
    slot->code = tmap(NULL, 1, TMAP_RESERVE | TMAP_NOWAIT, -1, 0, 0, NULL);
    if (slot->code == TMAP_FAILED)
      goto fail;
  }
  slot->closure = closure;
  closure->ftramp = slot;
  *code = (void *) slot->code;
  return closure;

fail:
  free(slot);
  free(closure);
  return NULL;
}

void ffi_closure_free(void *ptr) {
  struct closure_slot *slot = ((ffi_closure *) ptr)->ftramp;

  pthread_mutex_lock(&lock);
  slot->next = free_slots;
  free_slots = slot;
  pthread_mutex_unlock(&lock);
  free(ptr);
}

/* Puts a closure's function in the slot, for every thread.  */
static int fill_slot(struct closure_slot *slot,
		     const struct ffi_wasm_signature *s) {
  if (tmap(slot->code, 1, TMAP_FIXED, -1, (uintptr_t) s->closure,
	   s->closure_size, slot) != TMAP_FAILED) {
    slot->signature = s;
    return 1;
  }
  /* What was there may be gone, and then the slot is anybody's.  */
  tmap(slot->code, 1, TMAP_FIXED | TMAP_RESERVE | TMAP_NOWAIT, -1, 0, 0, NULL);
  slot->signature = NULL;
  return 0;
}

ffi_status
ffi_prep_closure_loc(ffi_closure *closure, ffi_cif *cif,
		     void (*fun)(ffi_cif *, void *, void **, void *),
		     void *user_data, void *codeloc) {
  struct closure_slot *slot = closure->ftramp;
  const struct ffi_wasm_signature *s = cif->signature;
  ffi_status status = FFI_OK;

  if (cif->abi != FFI_WASM32)
    return FFI_BAD_ABI;
  closure->cif = cif;
  closure->fun = fun;
  closure->user_data = user_data;

  pthread_mutex_lock(&lock);
  if (slot->signature != s && !fill_slot(slot, s))
    status = FFI_BAD_TYPEDEF;
  pthread_mutex_unlock(&lock);
  return status;
}
