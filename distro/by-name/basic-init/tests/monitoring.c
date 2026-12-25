#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <linux/netlink.h>
#include <linux/sock_diag.h>
#include <linux/unix_diag.h>
#include <signal.h>
#include <sys/mount.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/wait.h>

/* The counters that top, iotop, pstree and ss read. */

static void read_file(const char *path, char *buffer, size_t size)
{
	int fd = open(path, O_RDONLY);
	size_t used = 0;
	ssize_t length;

	if (fd == -1)
		test_perror(path);
	while ((length = read(fd, buffer + used, size - 1 - used)) > 0)
		used += length;
	buffer[used] = 0;
	close(fd);
}

static int wait_for_close(void *arg)
{
	int *ends = arg;
	char byte;

	close(ends[1]);
	return read(ends[0], &byte, 1) == 0 ? 0 : 1;
}

static void check_children(void)
{
	static char stack[64 * 1024] __attribute__((aligned(16)));
	char path[64], children[64], expected[32];
	int ends[2];
	pid_t child;

	if (pipe(ends) == -1)
		test_perror("pipe");
	child = clone(wait_for_close, stack + sizeof(stack), SIGCHLD, ends);
	if (child == -1)
		test_perror("clone");
	snprintf(path, sizeof(path), "/proc/self/task/%d/children", getpid());
	read_file(path, children, sizeof(children));
	snprintf(expected, sizeof(expected), "%d ", child);
	if (strcmp(children, expected) != 0)
		test_fail("children does not list the one child");
	close(ends[1]);
	waitpid(child, NULL, 0);
}

static void check_unix_diag(void)
{
	struct {
		struct nlmsghdr header;
		struct unix_diag_req request;
	} message = {
		.header = {
			.nlmsg_len = sizeof(message),
			.nlmsg_type = SOCK_DIAG_BY_FAMILY,
			.nlmsg_flags = NLM_F_REQUEST | NLM_F_DUMP,
		},
		.request = { .sdiag_family = AF_UNIX, .udiag_states = -1 },
	};
	char reply[4096] __attribute__((aligned(4)));
	int fd = socket(AF_NETLINK, SOCK_RAW, NETLINK_SOCK_DIAG);
	int pair[2];

	if (fd == -1 || socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == -1)
		test_perror("open sockets");
	if (send(fd, &message, sizeof(message), 0) == -1 ||
	    recv(fd, reply, sizeof(reply), 0) == -1)
		test_perror("ask for Unix sockets");
	if (((struct nlmsghdr *)reply)->nlmsg_type != SOCK_DIAG_BY_FAMILY)
		test_fail("no Unix socket was listed");
}

int main(void)
{
	static char buffer[16384];
	unsigned long before, after;

	mkdir("/proc", 0555);
	if (mount("proc", "/proc", "proc", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount proc");

	read_file("/proc/self/io", buffer, sizeof(buffer));
	before = strtoul(buffer + strlen("rchar: "), NULL, 10);
	read_file("/proc/vmstat", buffer, sizeof(buffer));
	if (!strstr(buffer, "\noom_kill "))
		test_fail("/proc/vmstat has no event counts");
	after = strlen(buffer);
	read_file("/proc/self/io", buffer, sizeof(buffer));
	if (strtoul(buffer + strlen("rchar: "), NULL, 10) < before + after)
		test_fail("/proc/self/io missed a read");

	check_children();
	check_unix_diag();
	test_pass();
}
