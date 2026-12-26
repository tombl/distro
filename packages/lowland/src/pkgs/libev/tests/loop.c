/* SPDX-License-Identifier: MIT */

/* Each event starts the next, so the order says that all of them came. */

#include <ev.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

static ev_timer timer;
static ev_signal usr1;
static ev_child child;
static ev_io readable;
static ev_stat file;
static int ends[2];

static void on_file(EV_P_ ev_stat *w, int events)
{
	(void)events;
	if (w->attr.st_size != 5)
		return;
	printf("file %d bytes\n", (int)w->attr.st_size);
	ev_stat_stop(EV_A_ w);
}

static void on_read(EV_P_ ev_io *w, int events)
{
	char text[16];
	ssize_t length = read(w->fd, text, sizeof(text));
	int fd;

	(void)events;
	printf("pipe %.*s\n", (int)length, text);
	ev_io_stop(EV_A_ w);

	ev_stat_init(&file, on_file, "/tmp/watched", 0.1);
	ev_stat_start(EV_A_ &file);
	fd = open("/tmp/watched", O_CREAT | O_WRONLY, 0600);
	if (write(fd, "12345", 5) == 5)
		close(fd);
}

static void on_child(EV_P_ ev_child *w, int events)
{
	(void)events;
	printf("child exited %d\n", WEXITSTATUS(w->rstatus));
	ev_child_stop(EV_A_ w);
	if (write(ends[1], "hello", 5) != 5)
		ev_break(EV_A_ EVBREAK_ALL);
}

static void on_signal(EV_P_ ev_signal *w, int events)
{
	char *argv[] = { "sh", "-c", "exit 3", NULL };
	char *envp[] = { NULL };
	pid_t pid;

	(void)events;
	printf("signal %d\n", w->signum);
	ev_signal_stop(EV_A_ w);
	if (posix_spawn(&pid, "/bin/sh", NULL, NULL, argv, envp))
		return;
	ev_child_init(&child, on_child, pid, 0);
	ev_child_start(EV_A_ &child);
}

static void on_timer(EV_P_ ev_timer *w, int events)
{
	(void)loop;
	(void)w;
	(void)events;
	puts("timer");
	raise(SIGUSR1);
}

int main(void)
{
	struct ev_loop *loop = ev_default_loop(0);

	if (!loop || ev_backend(loop) != EVBACKEND_EPOLL || pipe(ends))
		return 1;
	ev_timer_init(&timer, on_timer, 0.05, 0);
	ev_timer_start(loop, &timer);
	ev_signal_init(&usr1, on_signal, SIGUSR1);
	ev_signal_start(loop, &usr1);
	ev_io_init(&readable, on_read, ends[0], EV_READ);
	ev_io_start(loop, &readable);

	/* It returns when no watcher is left. */
	ev_run(loop, 0);
	puts("done");
	return 0;
}
