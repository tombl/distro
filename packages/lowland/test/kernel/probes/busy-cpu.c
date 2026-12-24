// The other tasks of a cpu, and what the kernel queues there, do not wait for
// a program that never enters the kernel.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define CHECK(condition)                                                      \
	do {                                                                  \
		if (!(condition)) {                                           \
			printf("%s:%d: %s (errno %d)\n", name, __LINE__,      \
			       #condition, errno);                            \
			exit(1);                                              \
		}                                                             \
	} while (0)

#define LOOPS 8

extern char **environ;
static const char *name = "setup";
static volatile unsigned long spins;
static double start;

static double now(void)
{
	struct timespec time;

	clock_gettime(CLOCK_MONOTONIC, &time);
	return time.tv_sec * 1e3 + time.tv_nsec / 1e6;
}

static void begin(const char *what)
{
	name = what;
	start = now();
}

static void end(void)
{
	printf("%s: %.1f ms\n", name, now() - start);
	CHECK(now() - start < 10000);
}

static pid_t spawn(const char *mode)
{
	char *argv[] = { "/test", (char *)mode, NULL };
	pid_t pid;

	CHECK(posix_spawn(&pid, "/test", NULL, NULL, argv, environ) == 0);
	return pid;
}

static int wait_for(pid_t pid)
{
	int status;

	CHECK(waitpid(pid, &status, 0) == pid);
	return status;
}

static void handler(int sig)
{
	(void)sig;
}

static int child(const char *mode)
{
	name = mode;
	if (!strcmp(mode, "exit"))
		return 7;
	if (!strcmp(mode, "alarm"))
		alarm(1);
	// Long enough to lose the cpu, and then the rest of the machine's.
	if (!strcmp(mode, "compute")) {
		for (int round = 0; round < 20; round++) {
			for (unsigned i = 0; i < 100000000; i++)
				spins++;
			CHECK(getppid() != 0);
		}
		CHECK(spins == 2000000000);
		return 7;
	}
	if (!strcmp(mode, "handler"))
		signal(SIGUSR1, handler);
	for (;;)
		spins++;
}

// A signal that nothing handles, to a loop that has lost its cpu.
static void check_signal(const char *mode, int sig)
{
	pid_t pid = spawn(mode);
	int status;

	usleep(300000);
	kill(pid, SIGUSR1);
	usleep(100000);
	begin(strsignal(sig));
	CHECK(kill(pid, sig) == 0);
	status = wait_for(pid);
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == sig);
	end();
}

int main(int argc, char **argv)
{
	cpu_set_t all;
	int status, fd, loops;
	pid_t pid[LOOPS], other;
	char path[32], line[32];

	setvbuf(stdout, NULL, _IOLBF, 0);
	if (argc > 1)
		return child(argv[1]);
	mount("proc", "/proc", "proc", 0, NULL);
	CHECK(sched_getaffinity(0, sizeof(all), &all) == 0);
	loops = CPU_COUNT(&all) * 2;
	CHECK(loops <= LOOPS);

	// More loops than cpus, so all of this has to take one from them.
	begin("start");
	for (int i = 0; i < loops; i++)
		pid[i] = spawn("loop");
	usleep(300000);
	end();

	begin("run a program");
	status = wait_for(spawn("exit"));
	CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 7);
	end();

	// Waits for an RCU grace period, so for every cpu.
	begin("unmount");
	CHECK(mount("tmpfs", "/tmp", "tmpfs", 0, NULL) == 0);
	CHECK(umount("/tmp") == 0);
	end();

	// Queues work on every cpu that has cached pages, and waits for it.
	begin("drop caches");
	CHECK((fd = open("/proc/sys/vm/drop_caches", O_WRONLY)) >= 0);
	CHECK(write(fd, "1", 1) == 1);
	close(fd);
	end();

	begin("sync");
	sync();
	end();

	begin("alarm");
	status = wait_for(spawn("alarm"));
	CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGALRM);
	end();

	begin("kill");
	for (int i = 0; i < loops; i++)
		CHECK(kill(pid[i], SIGKILL) == 0);
	for (int i = 0; i < loops; i++) {
		status = wait_for(pid[i]);
		CHECK(WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL);
	}
	end();

	check_signal("handler", SIGTERM);
	check_signal("handler", SIGQUIT);

	// Its worker has to read this, and does so at its next system call.
	other = spawn("compute");
	usleep(300000);
	begin("read its arguments");
	snprintf(path, sizeof(path), "/proc/%d/cmdline", other);
	CHECK((fd = open(path, O_RDONLY)) >= 0);
	CHECK(read(fd, line, sizeof(line)) == sizeof("/test\0compute"));
	CHECK(!strcmp(line + sizeof("/test"), "compute"));
	close(fd);
	end();
	CHECK(kill(other, SIGKILL) == 0);
	wait_for(other);

	// They lose their cpus, and get others, while they compute.
	name = "compute";
	start = now();
	for (int i = 0; i < loops; i++)
		pid[i] = spawn("compute");
	other = spawn("loop");
	for (int i = 0; i < loops; i++) {
		status = wait_for(pid[i]);
		CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 7);
	}
	CHECK(kill(other, SIGKILL) == 0);
	wait_for(other);
	printf("%s: %.1f ms\n", name, now() - start);
	return 0;
}
