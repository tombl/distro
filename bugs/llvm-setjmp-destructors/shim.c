// LLVM 22/23 landing pads call this; main's runtime renamed it.
int __gxx_wasm_personality_v0(void *);
int _Unwind_CallPersonality(void *p) { return __gxx_wasm_personality_v0(p); }
