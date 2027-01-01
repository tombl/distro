// Hot functions for comparing translators. No libc, no globals that need relocating.
typedef unsigned char u8; typedef unsigned int u32; typedef unsigned long long u64;
#define F __attribute__((noinline, used, visibility("default")))
F u32 crc32(const u8 *p, u32 n, const u32 *t) { u32 c = ~0u; while (n--) c = t[(c ^ *p++) & 255] ^ c >> 8; return ~c; }
F u32 sieve(u8 *f, u32 n) { u32 c = 0; for (u32 i = 2; i < n; i++) f[i] = 1;
  for (u32 i = 2; i < n; i++) if (f[i]) { c++; for (u64 j = (u64)i * i; j < n; j += i) f[j] = 0; } return c; }
F u32 fib(u32 n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
F void isort(int *a, int n) { for (int i = 1; i < n; i++) { int v = a[i], j = i - 1; while (j >= 0 && a[j] > v) { a[j + 1] = a[j]; j--; } a[j + 1] = v; } }
F void matmul(double *c, const double *a, const double *b, int n) { for (int i = 0; i < n; i++) for (int j = 0; j < n; j++) {
  double s = 0; for (int k = 0; k < n; k++) s += a[i * n + k] * b[k * n + j]; c[i * n + j] = s; } }
#define R(x, k) ((x) >> (k) | (x) << (32 - (k)))
F void sha256(u32 *h, const u8 *p, const u32 *K) { u32 w[64], s[8]; for (int i = 0; i < 16; i++) w[i] = p[i*4] << 24 | p[i*4+1] << 16 | p[i*4+2] << 8 | p[i*4+3];
  for (int i = 16; i < 64; i++) { u32 a = w[i-15], b = w[i-2]; w[i] = w[i-16] + (R(a,7)^R(a,18)^a>>3) + w[i-7] + (R(b,17)^R(b,19)^b>>10); }
  for (int i = 0; i < 8; i++) s[i] = h[i];
  for (int i = 0; i < 64; i++) { u32 t = s[7] + (R(s[4],6)^R(s[4],11)^R(s[4],25)) + ((s[4]&s[5])^(~s[4]&s[6])) + K[i] + w[i];
    u32 u = (R(s[0],2)^R(s[0],13)^R(s[0],22)) + ((s[0]&s[1])^(s[0]&s[2])^(s[1]&s[2]));
    s[7]=s[6]; s[6]=s[5]; s[5]=s[4]; s[4]=s[3]+t; s[3]=s[2]; s[2]=s[1]; s[1]=s[0]; s[0]=t+u; }
  for (int i = 0; i < 8; i++) h[i] += s[i]; }
// A bytecode loop: a switch, so an indirect jump (or a compare chain with -fno-jump-tables).
F u64 vm(const u8 *code, u64 n) { u64 a = 0, b = 1; const u8 *p = code; for (;;) switch (*p++) {
  case 0: a += b; break; case 1: b ^= a << 3; break; case 2: a = a * 31 + 7; break; case 3: b -= a >> 5; break;
  case 4: a ^= b; break; case 5: b += 0x9e3779b9; break; case 6: if (!--n) return a ^ b; p = code; break; default: return 0; } }
