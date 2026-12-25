# Fills the RAM-backed root with one-byte files, each of which takes a 64 KiB page.
cat > /tmp/fill.c <<'X'
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>
int main(void) {
  char p[64];
  mkdir("/fill", 0755);
  for (int i = 0; i < 80000; i++) {
    if (i % 100 == 0) { sprintf(p, "/fill/%d", i / 100); mkdir(p, 0755); }
    sprintf(p, "/fill/%d/%d", i / 100, i);
    int fd = open(p, O_CREAT | O_WRONLY, 0644);
    if (fd < 0 || write(fd, "x", 1) != 1) { printf("file %d: %s\n", i, strerror(errno)); return 1; }
    close(fd);
    if (i % 5000 == 0 || (i > 60000 && i % 200 == 0)) { printf("%d files\n", i); fflush(stdout); }
  }
}
X
cc -O2 /tmp/fill.c -o /tmp/fill
/tmp/fill && s=0 || s=$?
echo "fill exited $s"
