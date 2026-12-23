// PID 1 of an installed test machine. The boot initramfs starts it instead of
// /init when the root has it. It runs the test, /init, as its child, reaps
// every process that is reparented to it, and when the test exits sends the
// test's wait status to the host over vsock. Once the host has the status it
// closes the connection, and this powers the machine off.
//
// The host therefore decides the result from the test's exit status alone: a
// clean power-off with a status is a pass or a failure, a kernel panic or a
// power-off without a status is not a test result at all.

#define _GNU_SOURCE

#include <errno.h>
#include <linux/vm_sockets.h>
#include <spawn.h>
#include <stdio.h>
#include <string.h>
#include <sys/reboot.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

// Must match STATUS_PORT in protocol.ts.
#define STATUS_PORT 7357
#define TEST_PATH "/init"

extern char **environ;

static void power_off(void)
{
	sync();
	reboot(RB_POWER_OFF);
	// reboot() only returns on failure. PID 1 must not exit, which would
	// panic the kernel and turn a harness failure into a kernel failure.
	perror("vm-test-init: reboot");
	for (;;)
		pause();
}

static int write_all(int fd, const char *data, size_t size)
{
	while (size > 0) {
		ssize_t written = write(fd, data, size);

		if (written == -1) {
			if (errno == EINTR)
				continue;
			return -1;
		}
		data += written;
		size -= (size_t)written;
	}
	return 0;
}

// Sends one status line and waits for the host to close the connection, so
// the status cannot still be in flight when the machine powers off.
static void report(const char *status)
{
	struct sockaddr_vm address = {
		.svm_family = AF_VSOCK,
		.svm_cid = VMADDR_CID_HOST,
		.svm_port = STATUS_PORT,
	};
	char buffer[64];
	int fd = socket(AF_VSOCK, SOCK_STREAM | SOCK_CLOEXEC, 0);

	if (fd == -1) {
		perror("vm-test-init: socket(AF_VSOCK)");
		return;
	}
	if (connect(fd, (struct sockaddr *)&address, sizeof(address)) == -1) {
		perror("vm-test-init: connecting to the host");
		close(fd);
		return;
	}
	if (write_all(fd, status, strlen(status)) == -1) {
		perror("vm-test-init: sending the status");
		close(fd);
		return;
	}
	shutdown(fd, SHUT_WR);
	while (read(fd, buffer, sizeof(buffer)) > 0)
		;
	close(fd);
}

int main(void)
{
	char *argv[] = { TEST_PATH, NULL };
	char status_line[64];
	pid_t test;
	int status;
	int error;

	error = posix_spawn(&test, TEST_PATH, NULL, NULL, argv, environ);
	if (error != 0) {
		snprintf(status_line, sizeof(status_line), "error spawn %d\n", error);
		fprintf(stderr, "vm-test-init: starting %s: %s\n", TEST_PATH,
			strerror(error));
		report(status_line);
		power_off();
	}

	for (;;) {
		pid_t pid = waitpid(-1, &status, 0);

		if (pid == test)
			break;
		if (pid == -1 && errno != EINTR) {
			snprintf(status_line, sizeof(status_line),
				 "error wait %d\n", errno);
			perror("vm-test-init: waitpid");
			report(status_line);
			power_off();
		}
	}

	if (WIFEXITED(status))
		snprintf(status_line, sizeof(status_line), "exit %d\n",
			 WEXITSTATUS(status));
	else
		snprintf(status_line, sizeof(status_line), "signal %d\n",
			 WTERMSIG(status));
	report(status_line);
	power_off();
}
