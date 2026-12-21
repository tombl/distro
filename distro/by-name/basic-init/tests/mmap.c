#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <sys/mman.h>
#include <sys/wait.h>

static volatile uint32_t *shared, *alias, *private_file, *anon, *shared_anon;
static int fd;
static size_t page;
static char stack[128 * 1024] __attribute__((aligned(16)));

#define check(expr) do { if (!(expr)) test_fail(#expr); } while (0)

static int child(void *arg)
{
	if (*shared != 11 || *private_file != 19 || *anon != 23)
		return 1;
	*shared = 29;
	*private_file = 31;
	*shared_anon = 37;
	/* Only the kernel writes this anonymous page in the child. */
	if (pread(fd, (void *)anon, 4, page) != 4 || *anon != 29)
		return 2;
	return 0;
}

static int denied(void *arg)
{
	*alias = 41;
	return 1;
}

static int truncated(void *arg)
{
	return *shared;
}

static void run(int (*fn)(void *), int sig)
{
	int status;
	pid_t pid = clone(fn, stack + sizeof stack, SIGCHLD, NULL);

	if (pid == -1) test_perror("clone");
	check(waitpid(pid, &status, 0) == pid);
	if (sig)
		check(WIFSIGNALED(status) && WTERMSIG(status) == sig);
	else
		check(WIFEXITED(status) && WEXITSTATUS(status) == 0);
}

int main(void)
{
	const int rw = PROT_READ | PROT_WRITE;
	uint32_t word = 7;
	char path[] = "/mapping.XXXXXX";
	page = sysconf(_SC_PAGESIZE);
	fd = mkstemp(path);
	if (fd == -1) test_perror("mkstemp");
	check(!unlink(path));
	check(!ftruncate(fd, 2 * page));

	char *base = mmap(NULL, 2 * page, rw, MAP_SHARED, fd, 0);
	check(base != MAP_FAILED);
	shared = (void *)(base + page);
	alias = mmap(NULL, page, rw, MAP_SHARED, fd, page);
	private_file = mmap(NULL, page, rw, MAP_PRIVATE, fd, page);
	anon = mmap(NULL, page, rw, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
	shared_anon = mmap(NULL, page, rw, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
	check(alias != MAP_FAILED && private_file != MAP_FAILED);
	check(anon != MAP_FAILED && shared_anon != MAP_FAILED);
	check(pwrite(fd, &word, 4, page) == 4);
	check(*shared == 7 && *alias == 7 && *private_file == 7 && *anon == 0);
	*shared = 11;
	check(*alias == 11 && pread(fd, &word, 4, page) == 4 && word == 11);
	*private_file = 19;
	*anon = 23;
	check(*alias == 11);
	run(child, 0);
	check(*shared == 29 && *alias == 29 && *shared_anon == 37);
	check(*private_file == 19 && *anon == 23);
	check(!msync((void *)alias, page, MS_SYNC));
	check(pread(fd, &word, 4, page) == 4 && word == 29);

	check(!mprotect((void *)alias, page, PROT_READ));
	check(pread(fd, (void *)alias, 4, page) == -1 && errno == EFAULT);
	run(denied, SIGSEGV);
	check(!ftruncate(fd, page));
	run(truncated, SIGBUS);

	/* Replace the page without disturbing the other view of the file. */
	check(mmap((void *)alias, page, rw, MAP_FIXED | MAP_PRIVATE | MAP_ANONYMOUS,
		   -1, 0) == alias && !*alias);
	check(!munmap((void *)alias, page));
	check(pread(fd, (void *)alias, 4, 0) == -1 && errno == EFAULT);
	check(!munmap((void *)anon, page));
	check(!munmap((void *)shared_anon, page));
	check(!munmap((void *)private_file, page));
	check(!munmap(base, 2 * page));
	check(!close(fd));
	test_pass();
}
