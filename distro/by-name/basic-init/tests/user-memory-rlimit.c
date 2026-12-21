#define _GNU_SOURCE
#include "test.h"

#include <sys/mman.h>
#include <sys/resource.h>
#include <unistd.h>

int main(int argc, char **argv)
{
	const size_t page = getpagesize();
	const rlim_t limit = 16 * 1024 * 1024 + page - 1;
	struct rlimit r;
	char *next[] = { argv[0], "bounded", NULL };
	volatile unsigned char *last = NULL;

	if (getrlimit(RLIMIT_AS, &r))
		test_perror("getrlimit");
	if (argc != 2 || strcmp(argv[1], "bounded")) {
		r.rlim_cur = limit;
		if (setrlimit(RLIMIT_AS, &r))
			test_perror("setrlimit");
		execv(next[0], next);
		test_perror("bounded exec");
	}
	if (r.rlim_cur != limit)
		test_fail("exec changed RLIMIT_AS");

	/* The limit counts virtual mappings, including initially untouched pages. */
	for (size_t used = 0; ; used += page) {
		if (used >= limit)
			test_fail("mmap exceeded RLIMIT_AS");
		void *p = mmap(NULL, page, PROT_READ | PROT_WRITE,
			       MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
		if (p == MAP_FAILED)
			break;
		last = p;
	}
	if (!last || errno != ENOMEM)
		test_perror("exhaust RLIMIT_AS");
	last[page - 1] = 0x5a;
	if (last[page - 1] != 0x5a)
		test_fail("the final mapped byte was not writable");

	/* A one-byte increase completes a page and permits exactly one mapping. */
	r.rlim_cur++;
	if (setrlimit(RLIMIT_AS, &r))
		test_perror("raise RLIMIT_AS");
	if (mmap(NULL, page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) == MAP_FAILED)
		test_perror("mmap after raising RLIMIT_AS");
	if (mmap(NULL, page, PROT_NONE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0) != MAP_FAILED ||
	    errno != ENOMEM)
		test_fail("mmap exceeded raised RLIMIT_AS");
	test_pass();
}
