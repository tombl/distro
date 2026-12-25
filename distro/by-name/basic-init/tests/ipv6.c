#include "test.h"

#include <net/if.h>
#include <netinet/in.h>
#include <sys/ioctl.h>
#include <sys/socket.h>

/* One listener on [::] takes connections to ::1 and to 127.0.0.1. */

static void loopback_up(void)
{
	struct ifreq request = { .ifr_name = "lo", .ifr_flags = IFF_UP };
	int fd = socket(AF_INET, SOCK_DGRAM, 0);

	if (fd == -1 || ioctl(fd, SIOCSIFFLAGS, &request) == -1)
		test_perror("bring up lo");
	close(fd);
}

static void check_connection(int listener, const void *address,
			     socklen_t length, int mapped)
{
	int family = ((const struct sockaddr *)address)->sa_family;
	int client = socket(family, SOCK_STREAM, 0);
	struct sockaddr_in6 peer;
	socklen_t peer_length = sizeof(peer);
	char buffer[5];
	int server;

	if (client == -1 || connect(client, address, length) == -1)
		test_perror("connect");
	server = accept(listener, (struct sockaddr *)&peer, &peer_length);
	if (server == -1)
		test_perror("accept");
	if (!!IN6_IS_ADDR_V4MAPPED(&peer.sin6_addr) != mapped)
		test_fail("the peer has an address of the wrong family");
	if (write(client, "hello", 5) != 5 || read(server, buffer, 5) != 5 ||
	    memcmp(buffer, "hello", 5) != 0)
		test_fail("the connection lost its data");
	close(client);
	close(server);
}

int main(void)
{
	struct sockaddr_in6 any = { .sin6_family = AF_INET6 };
	struct sockaddr_in v4 = { .sin_family = AF_INET };
	socklen_t length = sizeof(any);
	int listener;

	loopback_up();
	listener = socket(AF_INET6, SOCK_STREAM, 0);
	if (listener == -1)
		test_perror("socket(AF_INET6)");
	if (bind(listener, (struct sockaddr *)&any, sizeof(any)) == -1 ||
	    listen(listener, 1) == -1 ||
	    getsockname(listener, (struct sockaddr *)&any, &length) == -1)
		test_perror("listen on [::]");

	any.sin6_addr = in6addr_loopback;
	check_connection(listener, &any, sizeof(any), 0);
	v4.sin_port = any.sin6_port;
	v4.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
	check_connection(listener, &v4, sizeof(v4), 1);
	test_pass();
}
