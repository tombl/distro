// Another program's changes to a watched directory arrive as inotify events, on
// the root's overlay as well as on tmpfs.
#include <errno.h>
#include <poll.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/inotify.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#define CHECK(x) do { if (!(x)) { \
	printf("FAIL %s:%d %s: %s\n", __FILE__, __LINE__, #x, strerror(errno)); \
	exit(1); } } while (0)

extern char **environ;

static void watch(const char *directory) {
	char command[256];
	int status, in = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
	unsigned want = IN_CREATE | IN_CLOSE_WRITE | IN_MOVED_FROM | IN_MOVED_TO | IN_DELETE;
	unsigned seen = 0;
	pid_t pid;
	CHECK(in >= 0);
	CHECK(mkdir(directory, 0755) == 0);
	CHECK(inotify_add_watch(in, directory, want) >= 0);
	snprintf(command, sizeof command, "cd %s && echo x >a && mv a b && rm b", directory);
	char *argv[] = {"sh", "-c", command, NULL};
	CHECK((errno = posix_spawnp(&pid, "sh", NULL, NULL, argv, environ)) == 0);
	while (seen != want) {
		_Alignas(struct inotify_event) char buf[4096];
		struct pollfd p = {.fd = in, .events = POLLIN};
		if (poll(&p, 1, 5000) != 1) {
			printf("FAIL %s: got events %x of %x\n", directory, seen, want);
			exit(1);
		}
		ssize_t n = read(in, buf, sizeof buf);
		CHECK(n > 0);
		for (char *at = buf; at < buf + n;) {
			struct inotify_event *event = (void *)at;
			CHECK(!strcmp(event->name, "a") || !strcmp(event->name, "b"));
			seen |= event->mask & want;
			at += sizeof *event + event->len;
		}
	}
	CHECK(waitpid(pid, &status, 0) == pid && status == 0);
	CHECK(rmdir(directory) == 0);
	close(in);
}

int main(void) {
	watch("/root/inotify-test");
	watch("/tmp/inotify-test");
	puts("inotify: ok");
}
