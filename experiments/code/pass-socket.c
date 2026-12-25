// A server hands a client's TCP socket to another program over a Unix socket,
// as Node's child.send(message, socket) does.
#include <arpa/inet.h>
#include <errno.h>
#include <net/if.h>
#include <netinet/in.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/epoll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#define CHECK(x) do { if (!(x)) { \
	printf("FAIL %s:%d %s: %s\n", __FILE__, __LINE__, #x, strerror(errno)); \
	exit(1); } } while (0)

extern char **environ;

static void wait_readable(int fd) {
	int ep = epoll_create1(EPOLL_CLOEXEC);
	struct epoll_event ev = {.events = EPOLLIN}, got;
	CHECK(ep >= 0);
	CHECK(epoll_ctl(ep, EPOLL_CTL_ADD, fd, &ev) == 0);
	CHECK(epoll_wait(ep, &got, 1, 10000) == 1);
	close(ep);
}

static void expect(int fd, const char *want) {
	char buf[64] = {0};
	size_t n = 0, len = strlen(want);
	while (n < len) {
		wait_readable(fd);
		ssize_t r = read(fd, buf + n, len - n);
		CHECK(r > 0);
		n += r;
	}
	CHECK(memcmp(buf, want, len) == 0);
}

static int child(void) {
	char byte, control[CMSG_SPACE(sizeof(int))];
	struct iovec iov = {&byte, 1};
	struct msghdr msg = {.msg_iov = &iov, .msg_iovlen = 1,
		.msg_control = control, .msg_controllen = sizeof control};
	wait_readable(3);
	CHECK(recvmsg(3, &msg, MSG_CMSG_CLOEXEC) == 1);
	struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
	CHECK(c && c->cmsg_level == SOL_SOCKET && c->cmsg_type == SCM_RIGHTS);
	int fd;
	memcpy(&fd, CMSG_DATA(c), sizeof fd);
	struct sockaddr_in peer;
	socklen_t len = sizeof peer;
	CHECK(getpeername(fd, (void *)&peer, &len) == 0 && peer.sin_family == AF_INET);
	expect(fd, "early");
	CHECK(write(fd, "from child", 10) == 10);
	expect(fd, "late");
	CHECK(write(fd, "bye", 3) == 3);
	return 0;
}

int main(int argc, char **argv) {
	if (argc > 1) return child();
	setvbuf(stdout, NULL, _IONBF, 0);
	int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	struct sockaddr_in addr = {.sin_family = AF_INET,
		.sin_addr.s_addr = htonl(INADDR_LOOPBACK)};
	socklen_t len = sizeof addr;
	CHECK(listener >= 0);
	struct ifreq lo = {.ifr_name = "lo", .ifr_flags = IFF_UP | IFF_RUNNING};
	CHECK(ioctl(listener, SIOCSIFFLAGS, &lo) == 0);
	CHECK(bind(listener, (void *)&addr, sizeof addr) == 0);
	CHECK(listen(listener, 1) == 0);
	CHECK(getsockname(listener, (void *)&addr, &len) == 0);
	int client = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
	CHECK(connect(client, (void *)&addr, sizeof addr) == 0);
	int server = accept4(listener, NULL, NULL, SOCK_CLOEXEC | SOCK_NONBLOCK);
	CHECK(server >= 0);

	int pair[2];
	CHECK(socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, pair) == 0);
	posix_spawn_file_actions_t actions;
	posix_spawn_file_actions_init(&actions);
	posix_spawn_file_actions_adddup2(&actions, pair[1], 3);
	char *args[] = {argv[0], "child", NULL};
	pid_t pid;
	errno = posix_spawn(&pid, argv[0], &actions, NULL, args, environ);
	CHECK(errno == 0);
	close(pair[1]);

	// Bytes that arrived before the handover go to the child.
	CHECK(write(client, "early", 5) == 5);
	char control[CMSG_SPACE(sizeof(int))] = {0};
	struct iovec iov = {"x", 1};
	struct msghdr msg = {.msg_iov = &iov, .msg_iovlen = 1,
		.msg_control = control, .msg_controllen = sizeof control};
	struct cmsghdr *c = CMSG_FIRSTHDR(&msg);
	c->cmsg_level = SOL_SOCKET;
	c->cmsg_type = SCM_RIGHTS;
	c->cmsg_len = CMSG_LEN(sizeof(int));
	memcpy(CMSG_DATA(c), &server, sizeof server);
	CHECK(sendmsg(pair[0], &msg, 0) == 1);
	close(server);

	expect(client, "from child");
	CHECK(write(client, "late", 4) == 4);
	expect(client, "bye");
	int status;
	CHECK(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && WEXITSTATUS(status) == 0);
	// The child held the last copy, so the client sees the end.
	char byte;
	wait_readable(client);
	CHECK(read(client, &byte, 1) == 0);
	puts("pass-socket: ok");
	return 0;
}
