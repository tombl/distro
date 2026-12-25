/* LIBS: -lz */
#include <zlib.h>
#include <string.h>
#include <stdio.h>
int main(void) { static unsigned char a[100000], b[200000], c[100000]; for (int i = 0; i < 100000; i++) a[i] = i * i >> 3; uLongf n = sizeof b, m = sizeof c; if (compress(b, &n, a, sizeof a) || uncompress(c, &m, b, n) || m != sizeof a || memcmp(a, c, m)) return 1; gzFile f = gzopen("x.gz", "w"); gzprintf(f, "%d", 42); gzclose(f); char s[9] = ""; gzread(f = gzopen("x.gz", "r"), s, 8); return strcmp(s, "42"); }
