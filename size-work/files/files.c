// Creates 20,000 files of 2 KB, 500 to a directory, on a fresh tmpfs, as bench.c does. Run 0 is cold, runs 1 to 5 are warm.
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mount.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
static void die(const char *w) { printf("bench error %s %s\n", w, strerror(errno)); fflush(stdout); _exit(1); }
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec + t.tv_nsec / 1e9; }
static char buf[2048];
int main(void) {
	memset(buf, 'x', sizeof buf); mkdir("/tmp", 0777);
	for (int r = 0; r < 6; r++) {
		if (mount("tmpfs", "/tmp", "tmpfs", 0, 0)) die("mount");
		double t = now();
		for (int i = 0; i < 20000; i++) {
			char n[32];
			if (i % 500 == 0) { sprintf(n, "/tmp/d%d", i / 500); if (mkdir(n, 0755)) die("mkdir"); }
			sprintf(n, "/tmp/d%d/%d", i / 500, i);
			int f = open(n, O_WRONLY | O_CREAT, 0644);
			if (f < 0 || write(f, buf, 2048) != 2048) die("file");
			close(f);
		}
		printf("bench files%d %.4f s\n", r, now() - t); fflush(stdout);
		if (umount("/tmp")) die("umount");
	}
	printf("bench done 1 -\n"); fflush(NULL); _exit(0);
}
