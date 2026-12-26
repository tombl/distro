// SPDX-License-Identifier: MIT

// Waits for a timer, a signal and data through a socket, with one method.

#include <event2/buffer.h>
#include <event2/bufferevent.h>
#include <event2/event.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>

static struct bufferevent *ends[2];

static void on_timer(evutil_socket_t fd, short what, void *arg)
{
	printf("timer\n");
	raise(SIGUSR1);
}

static void on_signal(evutil_socket_t signal, short what, void *arg)
{
	printf("signal %d\n", (int)signal);
	bufferevent_write(ends[0], "hello\n", 6);
}

static void on_read(struct bufferevent *end, void *arg)
{
	char *line = evbuffer_readln(bufferevent_get_input(end), NULL, EVBUFFER_EOL_LF);

	printf("read %s\n", line);
	free(line);
	event_base_loopexit(arg, NULL);
}

int main(int argc, char **argv)
{
	struct event_config *config = event_config_new();
	struct event_base *base;
	struct timeval soon = { .tv_usec = 10000 };
	evutil_socket_t pair[2];

	for (int i = 1; i < argc; i++)
		event_config_avoid_method(config, argv[i]);
	base = event_base_new_with_config(config);
	printf("%s\n", event_base_get_method(base));

	if (evutil_socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0)
		return 1;
	for (int i = 0; i < 2; i++) {
		evutil_make_socket_nonblocking(pair[i]);
		ends[i] = bufferevent_socket_new(base, pair[i], BEV_OPT_CLOSE_ON_FREE);
	}
	bufferevent_setcb(ends[1], on_read, NULL, NULL, base);
	bufferevent_enable(ends[1], EV_READ);
	event_add(evsignal_new(base, SIGUSR1, on_signal, NULL), NULL);
	event_add(evtimer_new(base, on_timer, NULL), &soon);
	return event_base_dispatch(base);
}
