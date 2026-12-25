/* The Lua benchmarks in C, with doubles and tagged-free arrays: what a compiler
** that knew all types would reach. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
static double now(void) { return (double)clock() / CLOCKS_PER_SEC; }
__attribute__((noinline)) static long fib(long n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
__attribute__((noinline)) static long sieve(long n) {
  char *p = malloc(n + 1); long c = 0; memset(p, 1, n + 1);
  for (long i = 2; i <= n; i++) if (p[i]) { c++; for (long long j = (long long)i * i; j <= n; j += i) p[j] = 0; }
  free(p); return c;
}
__attribute__((noinline)) static long mandel(int n) {
  long s = 0;
  for (int y = 0; y < n; y++) { double ci = 2.0 * y / n - 1.0;
    for (int x = 0; x < n; x++) { double cr = 2.0 * x / n - 1.5, zr = 0, zi = 0; int i = 0;
      while (i < 50 && zr * zr + zi * zi < 4.0) { double t = zr * zr - zi * zi + cr; zi = 2.0 * zr * zi + ci; zr = t; i++; }
      s += i; } }
  return s;
}
#define PI 3.141592653589793
#define SM (4 * PI * PI)
#define DP 365.24
struct body { double x, y, z, vx, vy, vz, mass; } b[5] = {
 {0,0,0,0,0,0,SM},
 {4.84143144246472090,-1.16032004402742839,-0.103622044471123109,0.00166007664274403694*DP,0.00769901118419740425*DP,-0.0000690460016972063023*DP,0.000954791938424326609*SM},
 {8.34336671824457987,4.12479856412430479,-0.403523417114321381,-0.00276742510726411831*DP,0.00499852801234917238*DP,0.0000230417297573763929*DP,0.000285885980666130812*SM},
 {12.8943695621391310,-15.1111514016986312,-0.223307578892655734,0.00296460137564761618*DP,0.00237847173959480950*DP,-0.0000296589568540237556*DP,0.0000436624404335156298*SM},
 {15.3796971148509165,-25.9193146099879641,0.179258772950371181,0.00268067772490389322*DP,0.00162824170038242295*DP,-0.0000951592254519715870*DP,0.0000515138902046611451*SM}};
__attribute__((noinline)) static void advance(double dt) {
  for (int i = 0; i < 5; i++) { for (int j = i + 1; j < 5; j++) {
      double dx = b[i].x - b[j].x, dy = b[i].y - b[j].y, dz = b[i].z - b[j].z, d2 = dx*dx + dy*dy + dz*dz, mag = dt / (sqrt(d2) * d2);
      double m = b[j].mass * mag; b[i].vx -= dx*m; b[i].vy -= dy*m; b[i].vz -= dz*m;
      m = b[i].mass * mag; b[j].vx += dx*m; b[j].vy += dy*m; b[j].vz += dz*m; }
    b[i].x += dt*b[i].vx; b[i].y += dt*b[i].vy; b[i].z += dt*b[i].vz; }
}
static void sort(long *a, long lo, long hi) {
  while (lo < hi) { long p = a[(lo + hi) / 2], i = lo, j = hi;
    do { while (a[i] < p) i++; while (p < a[j]) j--; if (i <= j) { long t = a[i]; a[i] = a[j]; a[j] = t; i++; j--; } } while (i <= j);
    if (j - lo < hi - i) { sort(a, lo, j); lo = i; } else { sort(a, i, hi); hi = j; } }
}
int main(int argc, char **argv) {
  const char *w = argv[1]; double t = now(); double r = 0;
  if (!strcmp(w, "fib")) r = fib(32);
  else if (!strcmp(w, "sieve")) for (int i = 0; i < 6; i++) r = sieve(1000000);
  else if (!strcmp(w, "mandel")) r = mandel(500);
  else if (!strcmp(w, "nbody")) { for (int i = 0; i < 200000; i++) advance(0.01); r = b[0].x; }
  else if (!strcmp(w, "sort")) { long *a = malloc(500000 * sizeof(long)); long long seed = 42; for (int i = 0; i < 500000; i++) a[i] = seed = (seed * 1103515245 + 12345) % 2147483648LL; sort(a, 0, 499999); r = a[0]; }
  printf("%s\t%.0f\t%f\n", w, r, now() - t);
}
