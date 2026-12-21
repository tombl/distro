// SPDX-License-Identifier: MIT
// Build once for both machines. No libc or memory.grow. The caller supplies
// 96 MiB at link time. The rings have identical page offsets and chain length.
typedef unsigned u32;
typedef unsigned long long u64;
__attribute__((import_module("linux"), import_name("syscall")))
int sc(int, int, int, int, int, int, int);

static u64 clock_ns(void)
{
	long long t[2];
	if (sc(403, 1, (int)t, 0, 0, 0, 0))
		__builtin_trap();
	return t[0] * 1000000000ULL + t[1];
}

static void report(u32 value, char end)
{
	char text[16];
	int i = 15;
	text[i] = end;
	do {
		text[--i] = '0' + value % 10;
		value /= 10;
	} while (value);
	sc(64, 1, (int)&text[i], 16 - i, 0, 0, 0);
}

enum { page = 65536, base = 16 * 1024 * 1024, step = 1 << 20 };
static __attribute__((noinline)) u32 chase(u32 p)
{
	for (unsigned i = 0; i < step; i++)
		p = *(volatile u32 *)p;
	return p;
}

static u32 location(unsigned i, unsigned stride, unsigned pages)
{
	// Permute the words in the 16 KiB ring. Keep VIPT cache index and
	// physical line alignment constant across the different VA layouts.
	return base + (i % pages) * stride * page + ((i * 1019u) % 4096u) * 4;
}

__attribute__((export_name("_start"))) void start(void)
{
	static const struct {
		unsigned stride, pages;
	} cases[] = { {1,1}, {1,2}, {64,2}, {1024,2}, {1,16}, {1,128}, {1,1024} };
	const unsigned count = sizeof(cases)/sizeof(*cases);
	sc(64, 1, (int)"RINGS\n", 6, 0, 0, 0);
	for (unsigned round = 0; round < 35; round++) {
		for (unsigned n = 0; n < count; n++) {
			unsigned k = (n + round) % count;
			unsigned stride = cases[k].stride, pages = cases[k].pages;
			for (unsigned i = 0; i < 4096; i++)
				*(u32 *)location(i, stride, pages) = location(i + 1, stride, pages);
			u64 t = clock_ns();
			u32 p = chase(base);
			u64 dt = clock_ns() - t;
			if (p != base || dt > 0xffffffffu) __builtin_trap();
			if (round >= 5) {
				report(stride, ' ');
				report(pages, ' ');
				report(dt, '\n');
			}
		}
	}
	sc(64, 1, (int)"RESULT=0\n", 9, 0, 0, 0);
	for (;;) sc(124, 0, 0, 0, 0, 0, 0);
}
