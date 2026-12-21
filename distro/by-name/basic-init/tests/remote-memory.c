#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <signal.h>
#include <stdint.h>
#include <stdlib.h>
#include <sys/mman.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

enum {
	reciprocal_iterations = 64,
	stack_size = 64 * 1024,
};

static char probe[] = "remote-vm-parent";

static void write_byte(int fd)
{
	char byte = 1;

	if (write(fd, &byte, sizeof(byte)) != sizeof(byte))
		test_perror("write synchronization byte");
}

static void read_byte(int fd)
{
	char byte;

	if (read(fd, &byte, sizeof(byte)) != sizeof(byte))
		test_perror("read synchronization byte");
}

static int open_mem(pid_t pid, int mode)
{
	char path[64];
	int fd;

	snprintf(path, sizeof(path), "/proc/%d/mem", pid);
	fd = open(path, mode);
	if (fd == -1)
		test_perror("open remote mem");
	return fd;
}

struct target_args {
	int ready;
	int release;
	volatile char *page;
};

static int parked_target(void *opaque)
{
	struct target_args *args = opaque;

	write_byte(args->ready);
	read_byte(args->release);
	return args->page[0] == 'c' ? 0 : 1;
}

static void test_parked_target(void)
{
	struct target_args args;
	char *stack = malloc(stack_size);
	char byte;
	int ready[2], release[2];
	int status, memfd;
	pid_t pid;

	if (!stack)
		test_perror("malloc target stack");
	if (pipe(ready) || pipe(release))
		test_perror("pipe target synchronization");

	args = (struct target_args) {
		.ready = ready[1],
		.release = release[0],
		.page = mmap(NULL, getpagesize(), PROT_READ | PROT_WRITE,
			     MAP_PRIVATE | MAP_ANONYMOUS, -1, 0),
	};
	if (args.page == MAP_FAILED)
		test_perror("mmap remote probe");
	args.page[0] = 'p';
	pid = clone(parked_target, stack + stack_size, SIGCHLD, &args);
	if (pid == -1)
		test_perror("clone parked target");

	read_byte(ready[0]);
	memfd = open_mem(pid, O_RDWR);
	off_t address = (off_t)(uintptr_t)args.page;
	if (pread(memfd, &byte, 1, address) != 1 || byte != 'p')
		test_fail("remote read missed inherited page");
	/* A kernel write into the sleeping child's mm must break COW. */
	if (pwrite(memfd, "c", 1, address) != 1)
		test_perror("remote write");
	if (args.page[0] != 'p')
		test_fail("remote write changed the parent");
	if (pread(memfd, &byte, 1, address) != 1 || byte != 'c')
		test_fail("remote write was not visible");

	write_byte(release[1]);
	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid parked target");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != 0)
		test_fail("target did not see remote write");
	if (pread(memfd, &byte, 1, address) != 0)
		test_fail("retained remote mem fd did not reach EOF after target exit");
	close(memfd);
	if (munmap((void *)args.page, getpagesize()))
		test_perror("munmap remote probe");
	free(stack);
}

struct peer_args {
	pid_t peer;
	int send;
	int receive;
};

/*
 * Both peers publish and consume a synchronization byte before each access.
 * With two logical CPUs this repeatedly overlaps A reading B and B reading A.
 */
static int run_peer(pid_t peer, int send_fd, int receive_fd,
		    const char *local, const char *expected)
{
	char result[sizeof(probe)];
	int failed = 0;
	int memfd;

	memcpy(probe, local, sizeof(probe));
	memfd = open_mem(peer, O_RDONLY);

	for (int i = 0; i < reciprocal_iterations; i++) {
		char byte = 1;
		ssize_t length;

		if (write(send_fd, &byte, sizeof(byte)) != sizeof(byte) ||
		    read(receive_fd, &byte, sizeof(byte)) != sizeof(byte))
			return 1;
		length = pread(memfd, result, sizeof(result),
			       (off_t)(uintptr_t)probe);
		if (length != sizeof(result) ||
		    memcmp(result, expected, sizeof(result)) != 0)
			failed = 1;
		/* Keep either peer from exiting while the other's read is live. */
		if (write(send_fd, &byte, sizeof(byte)) != sizeof(byte) ||
		    read(receive_fd, &byte, sizeof(byte)) != sizeof(byte))
			return 1;
	}

	close(memfd);
	return failed;
}

static int reciprocal_child(void *opaque)
{
	struct peer_args *args = opaque;

	return run_peer(args->peer, args->send, args->receive,
			"remote-vm-child!", "remote-vm-parent");
}

static void test_reciprocal_access(void)
{
	struct peer_args args;
	char *stack = malloc(stack_size);
	int parent_to_child[2], child_to_parent[2];
	int parent_result;
	int status;
	pid_t pid;

	if (!stack)
		test_perror("malloc reciprocal stack");
	if (pipe(parent_to_child) == -1 || pipe(child_to_parent) == -1)
		test_perror("pipe reciprocal synchronization");

	args = (struct peer_args) {
		.peer = getpid(),
		.send = child_to_parent[1],
		.receive = parent_to_child[0],
	};
	pid = clone(reciprocal_child, stack + stack_size, SIGCHLD, &args);
	if (pid == -1)
		test_perror("clone reciprocal peer");

	parent_result = run_peer(pid, parent_to_child[1], child_to_parent[0],
				 "remote-vm-parent", "remote-vm-child!");
	if (waitpid(pid, &status, 0) == -1)
		test_perror("waitpid reciprocal peer");
	if (parent_result || !WIFEXITED(status) || WEXITSTATUS(status) != 0)
		test_fail("reciprocal remote reads failed");

	free(stack);
}

int main(void)
{
	if (mkdir("/proc", 0555) == -1 && errno != EEXIST)
		test_perror("mkdir /proc");
	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount proc");

	test_parked_target();
	test_reciprocal_access();
	test_pass();
}
