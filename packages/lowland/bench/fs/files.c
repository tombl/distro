// SPDX-License-Identifier: MIT
//
// Times file operations on one directory, from inside a machine.
//
//   files <directory> <name prefix> <files> <rounds> <megabytes>
//
// Prints "<operation> <microseconds per operation>" once per round. Bulk
// reads and writes report MiB/s instead, under names ending in "_mibps".

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

#define SMALL 4096
#define CHUNK (128 * 1024)

static char data[CHUNK];
static char path[512], other[512];
static const char *root, *prefix;

static double now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1e6 + t.tv_nsec / 1e3;
}

static void check(int ok, const char *what) {
  if (ok) return;
  fprintf(stderr, "%s %s: %s\n", what, path, strerror(errno));
  exit(1);
}

static char *name(char *out, const char *suffix, int i) {
  snprintf(out, sizeof path, "%s/%s-%s-%d", root, prefix, suffix, i);
  return out;
}

#define TIMED(label, count, body)                          \
  do {                                                     \
    double start = now();                                  \
    for (int i = 0; i < (count); i++) body;                \
    printf("%s %.3f\n", label, (now() - start) / (count)); \
  } while (0)

int main(int argc, char **argv) {
  if (argc != 6) return 2;
  root = argv[1];
  prefix = argv[2];
  int files = atoi(argv[3]), rounds = atoi(argv[4]), chunks = atoi(argv[5]) * 8;
  struct stat st;

  for (int round = 0; round < rounds; round++) {
    // Contents differ by file and round, so a stale or misplaced read fails.
    TIMED("publish", files, {
      memset(data, 1 + (i + round) % 251, SMALL);
      int fd = open(name(path, "tmp", i), O_CREAT | O_EXCL | O_WRONLY, 0644);
      check(fd >= 0, "create");
      check(write(fd, data, SMALL) == SMALL, "write");
      check(close(fd) == 0, "close");
      check(rename(path, name(other, "file", i)) == 0, "rename");
    });
    TIMED("stat", files, {
      check(stat(name(path, "file", i), &st) == 0 && st.st_size == SMALL, "stat");
    });
    TIMED("stat_missing", files, {
      check(stat(name(path, "none", i), &st) < 0 && errno == ENOENT, "stat missing");
    });
    TIMED("read", files, {
      int fd = open(name(path, "file", i), O_RDONLY);
      check(fd >= 0, "open");
      check(read(fd, data, SMALL) == SMALL, "read");
      check(data[0] == (char)(1 + (i + round) % 251) && data[SMALL - 1] == data[0], "contents of");
      check(close(fd) == 0, "close");
    });
    TIMED("list", 8, {
      DIR *dir = opendir(root);
      check(dir != NULL, "opendir");
      int seen = 0;
      while (readdir(dir)) seen++;
      check(seen >= files + 2, "readdir");
      closedir(dir);
    });
    TIMED("unlink", files, check(unlink(name(path, "file", i)) == 0, "unlink"));

    if (chunks == 0) continue;
    memset(data, 'x', sizeof data);
    int fd = open(name(path, "bulk", 0), O_CREAT | O_TRUNC | O_WRONLY, 0644);
    check(fd >= 0, "create");
    double start = now();
    for (int i = 0; i < chunks; i++) check(write(fd, data, CHUNK) == CHUNK, "write");
    printf("write_mibps %.1f\n", chunks / 8 / ((now() - start) / 1e6));
    close(fd);
    // Opening the file again drops its cached pages: auto_inval_data sees a
    // new mtime, and without cached attributes each open checks it.
    fd = open(path, O_RDONLY);
    check(fd >= 0, "open");
    posix_fadvise(fd, 0, 0, POSIX_FADV_DONTNEED);
    start = now();
    for (int i = 0; i < chunks; i++) check(read(fd, data, CHUNK) == CHUNK, "read");
    printf("read_mibps %.1f\n", chunks / 8 / ((now() - start) / 1e6));
    close(fd);
    check(unlink(path) == 0, "unlink");
  }
  return 0;
}
