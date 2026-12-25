#include "test.h"

#include <net/ethernet.h>
#include <net/if.h>
#include <netinet/in.h>
#include <netpacket/packet.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>

/* A packet socket sees the frames of an interface and can send its own, which
 * is what DHCP clients, arping and tcpdump need. */

enum { payload_offset = ETH_HLEN + 20 + 8, experimental_protocol = 0x88b5 };

static ssize_t receive(int fd, char *buffer, size_t size)
{
	struct pollfd poll_fd = { .fd = fd, .events = POLLIN };
	ssize_t length;

	if (poll(&poll_fd, 1, 10000) != 1)
		test_fail("nothing arrived");
	length = recv(fd, buffer, size, 0);
	if (length == -1)
		test_perror("recv");
	return length;
}

static int packet_socket(int protocol)
{
	struct sockaddr_ll link = {
		.sll_family = AF_PACKET,
		.sll_protocol = htons(protocol),
		.sll_ifindex = if_nametoindex("lo"),
	};
	int fd = socket(AF_PACKET, SOCK_RAW, htons(protocol));

	if (fd == -1)
		test_perror("socket(AF_PACKET)");
	if (bind(fd, (struct sockaddr *)&link, sizeof(link)) == -1)
		test_perror("bind to lo");
	return fd;
}

int main(void)
{
	struct ifreq request = { .ifr_name = "lo", .ifr_flags = IFF_UP };
	struct sockaddr_in address = {
		.sin_family = AF_INET,
		.sin_addr.s_addr = htonl(INADDR_LOOPBACK),
	};
	socklen_t length = sizeof(address);
	int udp = socket(AF_INET, SOCK_DGRAM, 0);
	struct ether_header *header;
	char frame[2048];
	ssize_t size;
	int ip, experimental;

	if (udp == -1 || ioctl(udp, SIOCSIFFLAGS, &request) == -1 ||
	    bind(udp, (struct sockaddr *)&address, sizeof(address)) == -1 ||
	    getsockname(udp, (struct sockaddr *)&address, &length) == -1)
		test_perror("set up lo");
	ip = packet_socket(ETH_P_IP);
	experimental = packet_socket(experimental_protocol);

	if (sendto(udp, "hello", 5, 0, (struct sockaddr *)&address, length) != 5)
		test_perror("sendto");
	size = receive(ip, frame, sizeof(frame));
	if (size != payload_offset + 5 ||
	    memcmp(frame + payload_offset, "hello", 5) != 0)
		test_fail("the packet socket saw another frame");

	memset(frame, 0, sizeof(frame));
	header = (struct ether_header *)frame;
	header->ether_type = htons(experimental_protocol);
	strcpy(frame + ETH_HLEN, "raw");
	if (send(experimental, frame, 60, 0) != 60)
		test_perror("send a frame");
	memset(frame, 0, sizeof(frame));
	if (receive(experimental, frame, sizeof(frame)) != 60 ||
	    strcmp(frame + ETH_HLEN, "raw") != 0)
		test_fail("the frame did not arrive");
	test_pass();
}
