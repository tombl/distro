/*
 * Checks that the memory this process has not written yet reads as zero,
 * then writes a pattern over it: a host that gave a later process the same
 * memory without zeroing it would fail that process's check.
 *
 * A host reuses a memory only for a process that starts at least as large,
 * so this one never grows its memory: it writes only its data and stack,
 * never the heap.
 */
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#define SIZE (256 * 1024)

static unsigned char bss[SIZE];

static int check(const char *what, const volatile unsigned char *bytes)
{
	for (size_t i = 0; i < SIZE; i++) {
		if (bytes[i]) {
			printf("%s: byte %zu is %d\n", what, i, bytes[i]);
			return 1;
		}
	}
	return 0;
}

int main(void)
{
	unsigned char here;
	/*
	 * The stack grows down from here and never this deep in main: the
	 * toolchain gives programs 8 MiB of stack below their data.
	 */
	uintptr_t sp = (uintptr_t)&here;
	unsigned char *stack = sp > 4 * SIZE ? (unsigned char *)(sp - 4 * SIZE) : NULL;
	size_t pages = __builtin_wasm_memory_size(0);
	int bad = 0;

	bad |= check("bss", bss);
	if (stack)
		bad |= check("stack", stack);

	memset(bss, 0xa5, SIZE);
	if (stack)
		memset(stack, 0xa5, SIZE);
	if (__builtin_wasm_memory_size(0) != pages) {
		puts("grew its memory");
		return 1;
	}
	if (!bad)
		puts("zero");
	return bad;
}
