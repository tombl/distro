/* Times the functions of hot.c. bench [runs] */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include "hot.c"
static u8 buf[4 << 20] __attribute__((aligned(16)));
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static u32 seed; static u32 rnd(void) { seed = (seed * 1103515245u + 12345) & 0x7fffffff; return seed >> 8; }
static const u8 code[12] = { 0, 1, 2, 3, 4, 5, 2, 1, 0, 4, 3, 6 };
int main(int argc, char **argv) {
  int runs = argc > 1 ? atoi(argv[1]) : 5; double t[25]; double *d = (double *)buf;
  static u32 T[256], K[64]; for (u32 i = 0; i < 256; i++) { u32 c = i; for (int k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ c >> 1 : c >> 1; T[i] = c; } for (u32 i = 0; i < 64; i++) K[i] = i * 0x9e3779b9u;
  const char *names[] = { "crc32", "sieve", "fib", "isort", "matmul", "sha256", "vm" };
  for (int f = 0; f < 7; f++) { u64 r = 0; for (int i = 0; i < runs; i++) {
    if (f == 0) { seed = 1; for (int j = 0; j < 1 << 20; j++) buf[j] = rnd(); }
    if (f == 3) { seed = 1; for (int j = 0; j < 3000; j++) ((int *)buf)[j] = rnd(); }
    if (f == 4) for (int j = 0; j < 14400; j++) d[131072 + j] = (j % 17) * 0.5 + 1, d[262144 + j] = (j % 17) * 0.5 + 2;
    if (f == 5) memset(buf, 7, 32), memset(buf + 64, 3, 64);
    double s = now();
    switch (f) { case 0: r = crc32(buf, 1 << 20, T); break; case 1: r = sieve(buf, 1 << 20); break; case 2: r = fib(27); break;
      case 3: isort((int *)buf, 3000); r = ((int *)buf)[1500]; break; case 4: matmul(d, d + 131072, d + 262144, 120); r = d[777]; break;
      case 5: for (int k = 0; k < 2000; k++) sha256((u32 *)buf, buf + 64, K); r = *(u32 *)buf; break; case 6: r = vm(code, 60000); }
    t[i] = now() - s; }
    for (int i = 0; i < runs; i++) for (int j = i + 1; j < runs; j++) if (t[j] < t[i]) { double x = t[i]; t[i] = t[j]; t[j] = x; }
    printf("%-7s %9.2f ms  %llx\n", names[f], t[runs / 2], r); fflush(stdout); }
}
