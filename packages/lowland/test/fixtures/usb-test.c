// Exercises a FakeUsbDevice through libusb.
//   usb-test loopback     round trips, from one byte to several packets
//   usb-test timeout      a read times out, then the host sends; nothing is lost
//   usb-test bench        throughput of both directions, and round-trip latency
#include <libusb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define CHECK(expr)                                                                  \
	do {                                                                         \
		int check_rc = (expr);                                               \
		if (check_rc < 0) {                                                  \
			fprintf(stderr, "%s: %s\n", #expr, libusb_error_name(check_rc)); \
			exit(1);                                                     \
		}                                                                    \
	} while (0)

static double now(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec + ts.tv_nsec / 1e9;
}

static void loopback(libusb_device_handle *dev)
{
	static const int sizes[] = { 1, 63, 511, 512, 513, 4096, 65535 };
	static unsigned char out[65536], in[65536];
	for (size_t i = 0; i < sizeof(sizes) / sizeof(*sizes); i++) {
		int size = sizes[i], done, received = 0;
		for (int j = 0; j < size; j++)
			out[j] = (unsigned char)(j * 7 + size);
		CHECK(libusb_bulk_transfer(dev, 0x01, out, size, &done, 5000));
		while (received < size) {
			CHECK(libusb_bulk_transfer(dev, 0x81, in + received,
						   (int)sizeof(in) - received, &done, 5000));
			received += done;
		}
		if (received != size || memcmp(in, out, size)) {
			fprintf(stderr, "%d bytes came back wrong\n", size);
			exit(1);
		}
	}
	puts("loopback ok");
}

static void timeout(libusb_device_handle *dev)
{
	unsigned char in[512];
	int done;
	for (int i = 0; i < 3; i++) {
		int rc = libusb_bulk_transfer(dev, 0x81, in, sizeof(in), &done, 100);
		if (rc != LIBUSB_ERROR_TIMEOUT) {
			fprintf(stderr, "expected a timeout, got %s\n", libusb_error_name(rc));
			exit(1);
		}
	}
	puts("timed out");
	fflush(stdout);
	// The host sends "first", then "second", once it sees that line.
	for (int i = 0; i < 2; i++) {
		CHECK(libusb_bulk_transfer(dev, 0x81, in, sizeof(in), &done, 5000));
		printf("%.*s\n", done, in);
	}
}

static int inflight;
static long long moved, target;

static void LIBUSB_CALL finished(struct libusb_transfer *transfer)
{
	if (transfer->status != LIBUSB_TRANSFER_COMPLETED) {
		fprintf(stderr, "transfer status %d\n", transfer->status);
		exit(1);
	}
	moved += transfer->actual_length;
	if (moved < target)
		CHECK(libusb_submit_transfer(transfer));
	else
		inflight--;
}

static void stream(libusb_device_handle *dev, unsigned char endpoint, int size, int depth)
{
	double start = now();
	moved = 0;
	target = 32 << 20;
	for (int i = 0; i < depth; i++) {
		struct libusb_transfer *transfer = libusb_alloc_transfer(0);
		libusb_fill_bulk_transfer(transfer, dev, endpoint, calloc(1, size), size, finished,
					  NULL, 10000);
		CHECK(libusb_submit_transfer(transfer));
		inflight++;
	}
	while (inflight)
		CHECK(libusb_handle_events(NULL));
	printf("%s %6d bytes x%-2d %7.1f MB/s\n", endpoint & 0x80 ? "in " : "out", size, depth,
	       moved / 1e6 / (now() - start));
}

static void bench(libusb_device_handle *dev)
{
	unsigned char byte = 1, in[512];
	int done, rounds = 1000;
	double start = now();
	for (int i = 0; i < rounds; i++) {
		CHECK(libusb_bulk_transfer(dev, 0x01, &byte, 1, &done, 5000));
		CHECK(libusb_bulk_transfer(dev, 0x81, in, sizeof(in), &done, 5000));
	}
	printf("round trip, out then in: %.0f us\n", (now() - start) / rounds * 1e6);
	stream(dev, 0x82, 16384, 8);
	stream(dev, 0x82, 65536, 8);
	stream(dev, 0x02, 16384, 8);
	stream(dev, 0x02, 65536, 8);
}

int main(int argc, char **argv)
{
	const char *mode = argc > 1 ? argv[1] : "loopback";
	CHECK(libusb_init(NULL));
	libusb_device_handle *dev = libusb_open_device_with_vid_pid(NULL, 0x1209, 0xdf11);
	if (!dev) {
		fputs("no device\n", stderr);
		return 1;
	}
	CHECK(libusb_claim_interface(dev, 0));
	if (!strcmp(mode, "timeout"))
		timeout(dev);
	else if (!strcmp(mode, "bench"))
		bench(dev);
	else
		loopback(dev);
	libusb_close(dev);
	libusb_exit(NULL);
	return 0;
}
