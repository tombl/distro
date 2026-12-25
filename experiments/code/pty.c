// Starts a program on a new terminal without fork(), as node-pty.patch does:
// the child must lead a session, control the terminal, start in the given
// directory, inherit no other descriptors and get ^C from the terminal.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>

#define CHECK(x) do { if (!(x)) { \
	printf("FAIL %s:%d %s: %s\n", __FILE__, __LINE__, #x, strerror(errno)); \
	exit(1); } } while (0)

extern char **environ;

static char got[65536];
static size_t length;

static void expect(int master, const char *text) {
	while (!strstr(got, text)) {
		struct pollfd p = {.fd = master, .events = POLLIN};
		if (poll(&p, 1, 10000) != 1) {
			printf("FAIL no \"%s\" in: %s\n", text, got);
			exit(1);
		}
		ssize_t n = read(master, got + length, sizeof got - 1 - length);
		if (n <= 0) {
			printf("FAIL ended before \"%s\": %s\n", text, got);
			exit(1);
		}
		length += n;
	}
}

int main(void) {
	int master, slave, status;
	pid_t pid;
	struct winsize size = {.ws_row = 33, .ws_col = 101};
	CHECK(openpty(&master, &slave, NULL, NULL, &size) == 0);
	CHECK(fcntl(master, F_SETFD, FD_CLOEXEC) == 0);
	CHECK(fcntl(slave, F_SETFD, FD_CLOEXEC) == 0);

	posix_spawn_file_actions_t acts;
	posix_spawn_file_actions_init(&acts);
	posix_spawn_file_actions_addopen(&acts, 0, ptsname(master), O_RDWR, 0);
	posix_spawn_file_actions_adddup2(&acts, 0, 1);
	posix_spawn_file_actions_adddup2(&acts, 0, 2);
	posix_spawn_file_actions_addchdir_np(&acts, "/usr/share");

	sigset_t signals;
	posix_spawnattr_t attrs;
	posix_spawnattr_init(&attrs);
	posix_spawnattr_setflags(&attrs,
		POSIX_SPAWN_SETSID | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK);
	sigfillset(&signals);
	posix_spawnattr_setsigdefault(&attrs, &signals);
	sigemptyset(&signals);
	posix_spawnattr_setsigmask(&attrs, &signals);

	char *argv[] = {"sh", "-c",
		"echo cwd=$PWD; echo control >/dev/tty; echo size=$(stty size);"
		"for f in /proc/$$/fd/*; do case ${f##*/} in 0|1|2) ;; *)"
		" [ ! -e $f ] || echo leaked=$(readlink $f);; esac; done;"
		"echo ready; sleep 30; echo survived", NULL};
	CHECK((errno = posix_spawnp(&pid, "sh", &acts, &attrs, argv, environ)) == 0);
	close(slave);

	expect(master, "cwd=/usr/share\r\n");
	expect(master, "control\r\n");
	expect(master, "size=33 101\r\n");
	expect(master, "ready\r\n");
	if (strstr(got, "leaked")) {
		printf("FAIL %s\n", got);
		return 1;
	}
	CHECK(getsid(pid) == pid);
	CHECK(tcgetpgrp(master) == pid);
	usleep(200000);
	CHECK(write(master, "\3", 1) == 1);
	CHECK(waitpid(pid, &status, 0) == pid);
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGINT);

	// A program that does not exist is an error here, not in the child.
	argv[0] = "no-such-program";
	CHECK(posix_spawnp(&pid, argv[0], &acts, &attrs, argv, environ) == ENOENT);
	puts("ok");
}
