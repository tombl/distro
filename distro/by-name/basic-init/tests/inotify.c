#define _GNU_SOURCE

#include "test.h"

#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <sys/inotify.h>
#include <sys/stat.h>
#include <unistd.h>

static int fd;

/* Waits for one event, and checks what it says. */
static void expect(int watch, unsigned int mask, const char *name)
{
	static char buffer[4096] __attribute__((aligned(__alignof__(struct inotify_event))));
	static ssize_t length, position;
	const struct inotify_event *event;

	if (position == length) {
		struct pollfd poll_fd = { .fd = fd, .events = POLLIN };

		if (poll(&poll_fd, 1, 10000) != 1)
			test_fail("no event arrived");
		length = read(fd, buffer, sizeof(buffer));
		if (length <= 0)
			test_perror("read events");
		position = 0;
	}
	event = (const struct inotify_event *)(buffer + position);
	position += sizeof(*event) + event->len;
	if (event->wd != watch || (event->mask & ~IN_ISDIR) != mask)
		test_fail("unexpected event");
	if (strcmp(event->len ? event->name : "", name) != 0)
		test_fail("unexpected name");
}

static void append(const char *path)
{
	int file = open(path, O_WRONLY | O_CREAT | O_APPEND, 0644);

	if (file == -1)
		test_perror("open");
	if (write(file, "x", 1) != 1)
		test_perror("write");
	close(file);
}

static void *append_later(void *path)
{
	usleep(50000);
	append(path);
	return NULL;
}

int main(void)
{
	pthread_t thread;
	int directory, file;
	char byte;

	fd = inotify_init1(IN_CLOEXEC | IN_NONBLOCK);
	if (fd == -1)
		test_perror("inotify_init1");
	if (read(fd, &byte, 1) != -1 || errno != EAGAIN)
		test_fail("an idle instance had something to read");
	if (mkdir("/tmp/watched", 0755) == -1)
		test_perror("mkdir");
	directory = inotify_add_watch(fd, "/tmp/watched",
				      IN_CREATE | IN_MOVE | IN_DELETE);
	if (directory == -1)
		test_perror("watch a directory");

	append("/tmp/watched/a");
	expect(directory, IN_CREATE, "a");
	if (rename("/tmp/watched/a", "/tmp/watched/b") == -1)
		test_perror("rename");
	expect(directory, IN_MOVED_FROM, "a");
	expect(directory, IN_MOVED_TO, "b");

	/* What tail -f does: sleep until another task writes to the file. */
	file = inotify_add_watch(fd, "/tmp/watched/b", IN_MODIFY);
	if (file == -1)
		test_perror("watch a file");
	if (pthread_create(&thread, NULL, append_later, "/tmp/watched/b") != 0)
		test_fail("pthread_create failed");
	expect(file, IN_MODIFY, "");
	pthread_join(thread, NULL);

	if (inotify_rm_watch(fd, file) == -1)
		test_perror("inotify_rm_watch");
	expect(file, IN_IGNORED, "");
	if (unlink("/tmp/watched/b") == -1)
		test_perror("unlink");
	expect(directory, IN_DELETE, "b");
	test_pass();
}
