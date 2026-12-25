/* The generated code of a closure can't name the stack pointer: a static
   program's is a global of its own, not the one that tmap() offers.  */

	.globaltype	__stack_pointer, i32

/* void *ffi_wasm_move_stack (ptrdiff_t bytes): returns the new top.  */

	.section	.text.ffi_wasm_move_stack,"",@
	.hidden	ffi_wasm_move_stack
	.globl	ffi_wasm_move_stack
	.type	ffi_wasm_move_stack,@function
ffi_wasm_move_stack:
	.functype	ffi_wasm_move_stack (i32) -> (i32)
	global.get	__stack_pointer
	local.get	0
	i32.add
	local.tee	0
	global.set	__stack_pointer
	local.get	0
	end_function
