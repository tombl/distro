#define _GNU_SOURCE
#include "test.h"

#include <fcntl.h>
#include <linux/loop.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <unistd.h>

/*
 * What a build sandbox needs from the kernel, each used as a sandbox would:
 * user, mount, PID, UTS and IPC namespaces; the pids cgroup controller to
 * bound a build's processes; overlayfs with metadata-only copy-up and
 * directory renames over a shared lower layer; loop devices; and an EROFS
 * image, with xattrs, mounted straight from a file.
 */

static const size_t stack_size = 64 * 1024;
static char *stack;

static pid_t clone_child(int (*fn)(void *), void *arg)
{
	pid_t pid = clone(fn, stack + stack_size, SIGCHLD, arg);

	if (pid == -1)
		test_perror("clone");
	return pid;
}

static void expect_exit(pid_t pid, int code, const char *what)
{
	char message[128];
	int status;

	if (waitpid(pid, &status, 0) != pid)
		test_perror("waitpid");
	if (!WIFEXITED(status) || WEXITSTATUS(status) != code) {
		snprintf(message, sizeof(message), "%s: status %#x, want exit %d",
			 what, status, code);
		test_fail(message);
	}
}

static void write_file(const char *path, const char *data, size_t length)
{
	int fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0644);

	if (fd == -1)
		test_perror(path);
	if (write(fd, data, length) != (ssize_t)length)
		test_perror(path);
	close(fd);
}

static ssize_t read_file(const char *path, char *buffer, size_t size)
{
	int fd = open(path, O_RDONLY);
	ssize_t length;

	if (fd == -1)
		test_perror(path);
	length = read(fd, buffer, size - 1);
	if (length == -1)
		test_perror(path);
	buffer[length] = 0;
	close(fd);
	return length;
}

static void make_directory(const char *path)
{
	if (mkdir(path, 0755) == -1 && errno != EEXIST)
		test_perror(path);
}

static int pid_one(void *arg)
{
	(void)arg;
	return getpid() == 1 ? 0 : 1;
}

/* Runs in fresh namespaces; exits 0 if they behave as fresh ones. */
static int namespaced(void *arg)
{
	(void)arg;
	if (unshare(CLONE_NEWUSER | CLONE_NEWNS | CLONE_NEWPID | CLONE_NEWUTS |
		    CLONE_NEWIPC) == -1)
		return 10;
	if (sethostname("sandbox", 7) == -1)
		return 11;
	/* The first child in a new PID namespace is its init. */
	pid_t child = clone(pid_one, stack + stack_size, SIGCHLD, NULL);
	int status;

	if (child == -1)
		return 12;
	if (waitpid(child, &status, 0) != child || !WIFEXITED(status) ||
	    WEXITSTATUS(status) != 0)
		return 13;
	return 0;
}

static void test_namespaces(void)
{
	char host[64];

	expect_exit(clone_child(namespaced, NULL), 0, "namespaces");
	if (gethostname(host, sizeof(host)) == -1)
		test_perror("gethostname");
	if (strcmp(host, "sandbox") == 0)
		test_fail("sethostname in a new UTS namespace changed the host's");
}

/* Waits for the write end of the pipe to close, in every process. */
static int idle_until_closed(void *pipe)
{
	int *ends = pipe;
	char byte;

	close(ends[1]);
	read(ends[0], &byte, 1);
	return 0;
}

/* Joins the limited cgroup and forks up to its limit, then once past it. */
static int limited(void *arg)
{
	int gate[2];
	pid_t child;

	(void)arg;
	write_file("/sys/fs/cgroup/build/cgroup.procs", "0", 1);
	if (pipe(gate) == -1)
		return 20;
	/* pids.max is 2: this process and one child. */
	child = clone(idle_until_closed, stack + stack_size, SIGCHLD, gate);
	if (child == -1)
		return 21;
	if (clone(idle_until_closed, stack + stack_size, SIGCHLD, gate) != -1)
		return 22;
	if (errno != EAGAIN)
		return 23;
	close(gate[1]);
	waitpid(child, NULL, 0);
	return 0;
}

static void test_pids_cgroup(void)
{
	char controllers[256];

	make_directory("/sys");
	make_directory("/sys/fs");
	make_directory("/sys/fs/cgroup");
	if (mount("cgroup2", "/sys/fs/cgroup", "cgroup2", 0, NULL) == -1)
		test_perror("mount cgroup2");
	read_file("/sys/fs/cgroup/cgroup.controllers", controllers,
		  sizeof(controllers));
	if (!strstr(controllers, "pids"))
		test_fail("cgroup2 has no pids controller");
	write_file("/sys/fs/cgroup/cgroup.subtree_control", "+pids", 5);
	make_directory("/sys/fs/cgroup/build");
	write_file("/sys/fs/cgroup/build/pids.max", "2", 1);
	expect_exit(clone_child(limited, NULL), 0, "pids.max");
	if (rmdir("/sys/fs/cgroup/build") == -1)
		test_perror("rmdir cgroup");
}

static void test_overlay(void)
{
	static char data[64 * 1024];
	char buffer[sizeof(data) + 1];
	struct stat upper;

	memset(data, 'x', sizeof(data));
	make_directory("/ovl");
	make_directory("/ovl/lower");
	make_directory("/ovl/lower/directory");
	make_directory("/ovl/upper");
	make_directory("/ovl/work");
	make_directory("/ovl/merged");
	write_file("/ovl/lower/file", data, sizeof(data));
	if (mount("overlay", "/ovl/merged", "overlay", 0,
		  "lowerdir=/ovl/lower,upperdir=/ovl/upper,workdir=/ovl/work,"
		  "metacopy=on") == -1)
		test_perror("mount overlay");

	/* A metadata change copies up the inode, not its data. */
	if (chmod("/ovl/merged/file", 0600) == -1)
		test_perror("chmod");
	if (stat("/ovl/upper/file", &upper) == -1)
		test_perror("stat upper");
	if (getxattr("/ovl/upper/file", "trusted.overlay.metacopy", NULL, 0) == -1)
		test_fail("chmod copied up the file's data, not only its metadata");
	if (read_file("/ovl/merged/file", buffer, sizeof(buffer)) !=
		    (ssize_t)sizeof(data) ||
	    memcmp(buffer, data, sizeof(data)) != 0)
		test_fail("metacopy file reads wrong data");

	/* Renaming a lower directory needs redirect_dir. */
	if (rename("/ovl/merged/directory", "/ovl/merged/renamed") == -1)
		test_perror("rename lower directory");
	if (umount("/ovl/merged") == -1)
		test_perror("umount overlay");
}

static void test_loop(void)
{
	char data[4096], buffer[sizeof(data) + 1], path[32];
	int control, loop, backing, number;
	struct loop_config config = { 0 };

	for (size_t i = 0; i < sizeof(data); i++)
		data[i] = (char)(i * 7);
	write_file("/ovl/disk", data, sizeof(data));

	control = open("/dev/loop-control", O_RDWR);
	if (control == -1)
		test_perror("open /dev/loop-control");
	number = ioctl(control, LOOP_CTL_GET_FREE);
	if (number < 0)
		test_perror("LOOP_CTL_GET_FREE");
	snprintf(path, sizeof(path), "/dev/loop%d", number);
	loop = open(path, O_RDWR);
	if (loop == -1)
		test_perror(path);
	backing = open("/ovl/disk", O_RDWR);
	if (backing == -1)
		test_perror("open backing file");
	config.fd = backing;
	if (ioctl(loop, LOOP_CONFIGURE, &config) == -1)
		test_perror("LOOP_CONFIGURE");
	if (pread(loop, buffer, sizeof(data), 0) != (ssize_t)sizeof(data) ||
	    memcmp(buffer, data, sizeof(data)) != 0)
		test_fail("loop device reads wrong data");
	if (ioctl(loop, LOOP_CLR_FD) == -1)
		test_perror("LOOP_CLR_FD");
	close(backing);
	close(loop);
	close(control);
}

static void test_erofs_file(void)
{
	char buffer[64];
	ssize_t length;

	make_directory("/mnt");
	make_directory("/mnt/erofs");
	if (mount("/share/basic-init/image.erofs", "/mnt/erofs", "erofs",
		  MS_RDONLY, NULL) == -1)
		test_perror("mount erofs from a file");
	read_file("/mnt/erofs/hello", buffer, sizeof(buffer));
	if (strcmp(buffer, "hello from erofs\n") != 0)
		test_fail("erofs file has wrong contents");
	length = getxattr("/mnt/erofs/hello", "user.origin", buffer,
			  sizeof(buffer) - 1);
	if (length == -1)
		test_perror("getxattr on erofs");
	buffer[length] = 0;
	if (strcmp(buffer, "basic-init") != 0)
		test_fail("erofs xattr has the wrong value");
	if (umount("/mnt/erofs") == -1)
		test_perror("umount erofs");
}

int main(void)
{
	stack = malloc(stack_size);
	if (!stack)
		test_fail("malloc stack");
	if (mount("devtmpfs", "/dev", "devtmpfs", 0, NULL) == -1 && errno != EBUSY)
		test_perror("mount devtmpfs");

	test_namespaces();
	test_pids_cgroup();
	test_overlay();
	test_loop();
	test_erofs_file();
	test_pass();
}
