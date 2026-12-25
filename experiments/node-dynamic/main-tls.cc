// Works around bugs/static-pic-tls in the static build: does for the main
// thread what pthread_create() does for the others.
extern "C" void __wasm_init_tls(void *);
__attribute__((constructor(1))) static void init_main_tls(void) {
	__wasm_init_tls(__builtin_wasm_tls_base());
}
