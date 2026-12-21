#define _GNU_SOURCE
#include "test.h"

#include <signal.h>
#include <stdint.h>
#include <sys/wait.h>

/* (module (import "env" "memory" (memory 0 65536 shared))
 *   (func (export "add") (param i32) (result i32)
 *     local.get 0 i32.load i32.const 7 i32.add)) */
static const unsigned char code[] = {
	0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x01, 0x06, 0x01,
	0x60, 0x01, 0x7f, 0x01, 0x7f, 0x02, 0x12, 0x01, 0x03, 0x65, 0x6e,
	0x76, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x03, 0x00,
	0x80, 0x80, 0x04, 0x03, 0x02, 0x01, 0x00, 0x07, 0x07, 0x01, 0x03,
	0x61, 0x64, 0x64, 0x00, 0x00, 0x0a, 0x0c, 0x01, 0x0a, 0x00, 0x20,
	0x00, 0x28, 0x02, 0x00, 0x41, 0x07, 0x6a, 0x0b
};

typedef int (*add_fn)(int *);
static add_fn a, b;
static int value = 35;
static unsigned char stack[65536] __attribute__((aligned(16)));

static int child(void *arg)
{
	value = 12;
	return a(&value) != 19 || b(&value) != 21;
}

static add_fn publish(void *base)
{
	long slot = syscall(SYS_wasm_publish, base, sizeof code, "add");
	if (slot < 0) test_perror("publish");
	return (add_fn)(uintptr_t)slot;
}

int main(void)
{
	size_t page = sysconf(_SC_PAGESIZE);
	int rw = PROT_READ | PROT_WRITE, rx = PROT_READ | PROT_EXEC;
	unsigned char *p = mmap(NULL, page, rw, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	int status;

	if (p == MAP_FAILED) test_perror("mmap");
	memcpy(p, code, sizeof code);
	if (syscall(SYS_wasm_publish, p, sizeof code, "add") != -1 || errno != EACCES)
		test_fail("published from writable memory");
	if (mprotect(p, page, rx)) test_perror("make executable");
	if (syscall(SYS_wasm_publish, p, sizeof code, "absent") != -1 || errno != ENOENT)
		test_fail("resolved an absent export");
	a = publish(p);
	if (mprotect(p, page, rw)) test_perror("make writable");
	p[sizeof code - 3] = 9;
	if (mprotect(p, page, rx)) test_perror("replace code");
	b = publish(p);
	if (munmap(p, page)) test_perror("unmap code");
	if (a(&value) != 42 || b(&value) != 44) test_fail("stale code or data");
	pid_t pid = clone(child, stack + sizeof stack, SIGCHLD, NULL);
	if (pid < 0) test_perror("clone");
	if (waitpid(pid, &status, 0) != pid || status || value != 35)
		test_fail("published code did not use child's mappings");
	test_pass();
}
