/*
 * An interpreter that has itself specialized while it runs, and what weval has
 * to get right for that: a private stack pointer, a shared memory with atomics,
 * and calls to functions that have no table slot of their own.
 */
#include <weval.h>

#define EXPORT(name) __attribute__((export_name(#name)))

WEVAL_DEFINE_GLOBALS()

enum op { ADD, LOOP, TRACE, HALT };
static const uint32_t program[] = { ADD, 3, TRACE, 0, LOOP, 0, HALT, 0 };

__attribute__((import_module("host"), import_name("trace"))) void
host_trace(int);
static _Atomic int traced;

/* Has a stack frame, and calls out of the program. */
__attribute__((noinline)) static void trace(int *value)
{
	traced += *value;
	host_trace(*value);
}

static int interpret(const uint32_t *code, uint32_t count)
{
	uint32_t pc = 0;
	int sum = 0;

	weval_push_context(pc);
	for (;;) {
		uint32_t op = code[pc], arg = code[pc + 1];
		pc += 2;
		switch (op) {
		case ADD:
			sum += arg;
			break;
		case LOOP:
			if (--count) {
				pc = arg;
				/* Merged, the calls would get a pc that varies. */
				__attribute__((nomerge)) weval_update_context(pc);
				continue;
			}
			break;
		case TRACE:
			trace(&(int){ sum });
			break;
		case HALT:
			weval_pop_context();
			return sum;
		}
		__attribute__((nomerge)) weval_update_context(pc);
	}
}
WEVAL_DEFINE_TARGET(1, interpret)

typedef int run_fn(const uint32_t *, uint32_t);
static run_fn *specialized;
static weval_req_t request;
static struct {
	weval_req_arg_t code;
	uint8_t bytes[sizeof(program)];
	weval_req_arg_t count;
} args;

EXPORT(request) void make_request(void)
{
	args.code.specialize = 1;
	args.code.ty = weval_req_arg_buffer;
	args.code.u.buffer.len = sizeof(program);
	args.code.u.buffer.padded_len = sizeof(program);
	__builtin_memcpy(args.bytes, program, sizeof(program));
	args.count.ty = weval_req_arg_none;
	request.func = (weval_func_t)interpret;
	request.argbuf = (uint8_t *)&args;
	request.arglen = sizeof(args);
	request.specialized = (weval_func_t *)&specialized;
	weval_request(&request);
}

EXPORT(run) int run(uint32_t count, int fast)
{
	return (fast ? specialized : interpret)(program, count);
}

EXPORT(traced) int get_traced(void)
{
	return traced;
}
