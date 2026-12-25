#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
struct sa { uint16_t family, psm; uint8_t addr[6]; uint16_t cid; uint8_t type; } ;
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
int main(int c, char **v) {
	int fd = socket(31, SOCK_SEQPACKET, 0), n = 1000;
	struct sa a = { 31, 0, {0}, 4, 1 };
	if (bind(fd, (void *)&a, sizeof a)) { perror("bind"); return 1; }
	a.type = 2;
	unsigned b[6]; sscanf(v[1], "%x:%x:%x:%x:%x:%x", b+5, b+4, b+3, b+2, b+1, b);
	for (int i = 0; i < 6; i++) a.addr[i] = b[i];
	double t = now();
	if (connect(fd, (void *)&a, sizeof a)) { perror("connect"); return 1; }
	printf("connect %.1f ms\n", (now() - t) * 1e3);
	uint8_t p[600], mtu[] = { 2, 5, 2 };
	write(fd, mtu, 3); read(fd, p, sizeof p);
	uint8_t decl[] = { 0x0a, 2, 0 }, rd[] = { 0x0a, 9, 0 };
	t = now(); for (int i = 0; i < n; i++) { write(fd, decl, 3); if (read(fd, p, sizeof p) < 1 || p[0] != 0x0b) return 2; }
	printf("ATT round trip, answered by the bridge: %.0f us\n", (now() - t) / n * 1e6);
	t = now(); for (int i = 0; i < n; i++) { write(fd, rd, 3); if (read(fd, p, sizeof p) != 2 || p[1] != 87) return 3; }
	printf("GATT read, through the fake's 1 ms delay: %.0f us\n", (now() - t) / n * 1e6);
	uint8_t w[515] = { 0x52, 0x11, 0 };
	t = now(); for (int i = 0; i < n; i++) write(fd, w, sizeof w);
	write(fd, rd, 3); read(fd, p, sizeof p);
	printf("write commands of 512 bytes: %.0f KB/s\n", n * 512 / (now() - t) / 1e3);
	return 0;
}
