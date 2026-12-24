#define _GNU_SOURCE

#include <sched.h>
#include <linux/capability.h>
#include <linux/securebits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

/*
 * Execs from a CLONE_VM (vfork) child and from a plain clone child must give
 * the new image the credentials execve() defines, whether the child changed
 * its own credentials first, as login and sudo do, or the image is set-id.
 *
 * `exec-creds check <uid> <euid> <gid> <egid>` exits 0 if it runs with
 * exactly those ids, else prints what it has and exits 1.
 *
 * `exec-creds run <vfork|fork> <caller-uid> <child-uid|-> <image> <uid>
 * <euid> <gid> <egid>`, run as root, clones a process that becomes
 * <caller-uid>, which clones a child that becomes <child-uid> (if given) and
 * execs `<image> check ...`. It exits with the image's status.
 *
 * `exec-creds system <step>...`, run as root, changes its own credentials step
 * by step, then exits 0 if a command it gives system() runs.
 */

#define STACK_SIZE (256 * 1024)

/* Raw syscalls: libc's set*id() may coordinate threads, unsafe in vfork. */
static int become(uid_t id)
{
	if (syscall(SYS_setgroups, 0, NULL) ||
	    syscall(SYS_setresgid, id, id, id) ||
	    syscall(SYS_setresuid, id, id, id))
		return -1;
	return 0;
}

static int check(char **want)
{
	uid_t uid = getuid(), euid = geteuid();
	gid_t gid = getgid(), egid = getegid();

	if (uid == (uid_t)atoi(want[0]) && euid == (uid_t)atoi(want[1]) &&
	    gid == (gid_t)atoi(want[2]) && egid == (gid_t)atoi(want[3]))
		return 0;
	fprintf(stderr, "got uid %u euid %u gid %u egid %u, want %s %s %s %s\n",
		uid, euid, gid, egid, want[0], want[1], want[2], want[3]);
	return 1;
}

static int set_caps(unsigned int caps)
{
	struct __user_cap_header_struct header = {
		.version = _LINUX_CAPABILITY_VERSION_3,
	};
	struct __user_cap_data_struct data[2] = {
		{ .permitted = caps, .effective = caps },
	};

	return syscall(SYS_capset, &header, data);
}

static int take_step(const char *step)
{
	if (!strcmp(step, "keepcaps"))
		return prctl(PR_SET_KEEPCAPS, 1, 0, 0, 0);
	if (!strcmp(step, "noroot"))
		return prctl(PR_SET_SECUREBITS, SECBIT_NOROOT, 0, 0, 0);
	if (!strcmp(step, "user"))
		return become(1000);
	if (!strcmp(step, "one-cap"))
		return set_caps(1U << CAP_NET_BIND_SERVICE);
	if (!strcmp(step, "no-caps"))
		return set_caps(0);
	if (!strcmp(step, "userns"))
		return unshare(CLONE_NEWUSER);
	fprintf(stderr, "unknown step\n");
	return -1;
}

static int run_system(char **steps)
{
	int status;

	for (; *steps; steps++) {
		if (take_step(*steps)) {
			perror(*steps);
			return 2;
		}
	}
	status = system("exit 7");
	if (WIFEXITED(status) && WEXITSTATUS(status) == 7)
		return 0;
	fprintf(stderr, "system() returned %#x\n", status);
	return 1;
}

struct child {
	unsigned long flags;
	const char *caller_uid;
	const char *child_uid;
	char **argv;
};

static int clone_and_wait(int (*fn)(void *), unsigned long flags, void *arg);

static int exec_child(void *arg)
{
	struct child *c = arg;

	if (strcmp(c->child_uid, "-") && become(atoi(c->child_uid)))
		_exit(126);
	execv(c->argv[0], c->argv);
	_exit(127);
}

/* The caller runs in a process of its own, so root stays root in main(). */
static int caller(void *arg)
{
	struct child *c = arg;

	if (atoi(c->caller_uid) != 0 && become(atoi(c->caller_uid)))
		_exit(125);
	_exit(clone_and_wait(exec_child, c->flags, c));
}

static int wait_for(pid_t pid)
{
	int status;

	if (pid < 0) {
		perror("clone");
		return 1;
	}
	if (waitpid(pid, &status, __WALL) != pid) {
		perror("waitpid");
		return 1;
	}
	if (!WIFEXITED(status)) {
		fprintf(stderr, "child killed by signal %d\n", WTERMSIG(status));
		return 1;
	}
	return WEXITSTATUS(status);
}

static int clone_and_wait(int (*fn)(void *), unsigned long flags, void *arg)
{
	char *stack = malloc(STACK_SIZE);
	int status;

	if (!stack)
		return 1;
	status = wait_for(clone(fn, stack + STACK_SIZE, flags | SIGCHLD, arg));
	free(stack);
	return status;
}

int main(int argc, char **argv)
{
	char *exec_argv[7];
	struct child c;

	if (argc == 6 && !strcmp(argv[1], "check"))
		return check(argv + 2);
	if (argc >= 2 && !strcmp(argv[1], "system"))
		return run_system(argv + 2);
	if (argc != 10 || strcmp(argv[1], "run")) {
		fprintf(stderr, "usage: see the comment in exec-creds.c\n");
		return 2;
	}

	exec_argv[0] = argv[5];
	exec_argv[1] = "check";
	memcpy(&exec_argv[2], &argv[6], 4 * sizeof(char *));
	exec_argv[6] = NULL;
	c.flags = !strcmp(argv[2], "vfork") ? CLONE_VM | CLONE_VFORK : 0;
	c.caller_uid = argv[3];
	c.child_uid = argv[4];
	c.argv = exec_argv;
	return clone_and_wait(caller, 0, &c);
}
