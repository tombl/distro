#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <time.h>
#include <unistd.h>
#include "weval-chunk.h"
struct Spot g_spot[SPOTS];
static struct { u64 ip, to[TARGETS]; } g_jumps[4096];  // indirect jumps, by their address
u64 g_slow, g_interp;
static u64 g_calls, g_next_try;
static u32 g_spots, g_depth, g_round;
static int g_on = -1, g_hot, g_period, g_rounds, g_most, g_stats;
static double g_t0, g_ready;
int StockDecode(struct XedDecodedInst *, const void *, size_t, u64) __asm__("DecodeInstruction");
void CheckForSignals(struct Machine *);

static double Now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static int Env(const char *name, int otherwise) { const char *s = getenv(name); return s ? atoi(s) : otherwise; }
void JitStats(void) {
  fprintf(stderr, "bw: interpreted %llu, slow %llu, entered %llu, spots %u, rounds %u, first code at %.0f ms, end %.0f ms\n",
          (unsigned long long)g_interp, (unsigned long long)g_slow, (unsigned long long)g_calls, g_spots, g_round, g_ready ? g_ready - g_t0 : 0, Now() - g_t0);
}
static void Init(void) {
  extern void *volatile g_keep[];
  (void)g_keep[0];
  g_t0 = Now();
  g_on = Env("BW", 1), g_hot = Env("BW_HOT", 200), g_period = Env("BW_PERIOD", 2000000), g_rounds = Env("BW_ROUNDS", 4);
  g_most = Env("BW_MOST", 60), g_stats = Env("BW_STATS", 1);
  g_next_try = g_period;
}

static int Fetch(struct Machine *m, u64 ip, struct XedDecodedInst *x) {
  u8 b[15]; int n = 0;
  for (; n < 15; ++n) { u8 *p = SpyAddress(m, ip + n); if (!p) break; b[n] = *p; }
  return n && !StockDecode(x, b, n, XED_MODE_LONG) && x->length;
}
#define MOST 3000
// Every instruction that can be reached from the entry without a call or a return.
static struct Dec *Region(struct Machine *m, u64 entry, u32 *count) {
  static struct Dec d[MOST]; static u64 todo[MOST * 2]; static u64 key[8192]; static i32 val[8192];
  u32 n = 0, t = 0;
  memset(key, 0, sizeof key);
#define SLOT(ip_) ({ u32 h = ((ip_) * 0x9E3779B1u >> 7) & 8191; while (key[h] && key[h] != (ip_)) h = (h + 1) & 8191; h; })
#define NUMBER(ip_) ({ u32 h_ = SLOT(ip_); key[h_] ? val[h_] : -1; })
  todo[t++] = entry;
  while (t) {
    u64 ip = todo[--t];
    while (n < MOST && t < MOST * 2 - 16) {
      struct XedDecodedInst x[1] = {0};
      u32 h = SLOT(ip);
      if (key[h] || !Fetch(m, ip, x)) break;
      u64 rde = x->op.rde, next = ip + Oplength(rde); u32 op = Mopcode(rde);
      key[h] = ip, val[h] = n;
      struct Dec *e = &d[n++];
      *e = (struct Dec){.rde = rde, .disp = x->op.disp, .uimm0 = x->op.uimm0, .ip = ip, .next = -1, .taken = -1};
      for (int i = 0; i < TARGETS; ++i) e->targets[i] = -1;
      if ((op >= 0x70 && op <= 0x7f) || (op >= 0x180 && op <= 0x18f)) todo[t++] = next + x->op.disp;
      else if (op == 0xe9 || op == 0xeb) { ip = next + x->op.disp; continue; }
      else if (op == 0xc3 || op == 0xc2 || op == 0xf4 || op == 0x10b || op == 0x105) break;
      else if (op == 0xff && ModrmReg(rde) == 4) {
        u32 j = ip & 4095;
        if (g_jumps[j].ip == ip) for (int i = 0; i < TARGETS; ++i) if ((e->target_ip[i] = g_jumps[j].to[i])) todo[t++] = e->target_ip[i];
        break;
      }
      ip = next;
    }
  }
  for (u32 i = 0; i < n; ++i) {
    u64 next = d[i].ip + Oplength(d[i].rde); u32 op = Mopcode(d[i].rde);
    d[i].next = NUMBER(next);
    if ((op >= 0x70 && op <= 0x7f) || (op >= 0x180 && op <= 0x18f) || op == 0xe9 || op == 0xeb) d[i].taken = NUMBER(next + d[i].disp);
    for (int k = 0; k < TARGETS; ++k) if (d[i].target_ip[k]) d[i].targets[k] = NUMBER(d[i].target_ip[k]);
  }
  *count = n;
  return d;
}
static u64 g_covered[65536];
static u64 *Cover_(u64 ip) { u32 i = (ip * 0x9E3779B1u >> 5) & 65535; while (g_covered[i] && g_covered[i] != ip) i = (i + 1) & 65535; return &g_covered[i]; }
static bool Covered(u64 ip) { return *Cover_(ip) == ip; }
static void Cover(u64 ip) { static u32 n; u64 *c = Cover_(ip); if (!*c && n < 50000) ++n, *c = ip; }
static u32 *Arg(u32 *p, u32 ty, u64 x) { p[0] = 1, p[1] = ty; memcpy(p + 2, &x, 8); return p + 4; }
static u32 g_total;
static bool Request(struct Machine *m, struct Spot *s) {
  u32 n; struct Dec *d;
  // A loop is in the region of its function, unless that's entered too rarely to count.
  if (!s->called && Covered(s->ip)) return false;
  d = Region(m, s->ip, &n);
  for (u32 i = 0; i < n; ++i) Cover(d[i].ip);
  g_total += n;
  u32 len = n * sizeof *d, total = 16 * 3 + len;
  u8 *buf = calloc(1, total);
  u32 *p = Arg((u32 *)buf, weval_req_arg_i32, (uintptr_t)m);
  p[0] = 1, p[1] = weval_req_arg_buffer, p[2] = len, p[3] = len;
  memcpy(p + 4, d, len);
  s->code = (struct Dec *)(p + 4);  // stays, as an indirect jump's targets are read from it
  Arg((u32 *)((u8 *)(p + 4) + len), weval_req_arg_i32, 0);
  weval_req_t *r = calloc(1, sizeof *r);
  r->func = (weval_func_t)Run, r->argbuf = buf, r->arglen = total, r->user_id = g_spots;
  r->specialized = (weval_func_t *)&s->run;
  weval_request(r);
  if (g_stats > 1) fprintf(stderr, "bw: region %llx count %u, %u instructions\n", (unsigned long long)s->ip, s->count, n);
  return true;
}
// Functions first, then by how often they're entered.
static int Hotter(const void *a, const void *b) {
  int f = (*(struct Spot **)b)->called - (*(struct Spot **)a)->called;
  if (f) return f;
  u32 x = (*(struct Spot **)a)->count, y = (*(struct Spot **)b)->count; return x < y ? 1 : x > y ? -1 : 0; }
static void Compile(struct Machine *m) {
  static struct Spot *hot[SPOTS]; u32 n = 0; char a[64], b[64]; double t[4];
  g_next_try = g_interp + g_period;
  for (u32 i = 0; i < SPOTS; ++i) if (g_spot[i].ip && !g_spot[i].asked && g_spot[i].count >= g_hot) hot[n++] = &g_spot[i];
  if (!n) return;
  qsort(hot, n, sizeof *hot, Hotter);
  if (n > g_most) n = g_most;
  u32 asked = 0; g_total = 0;
  static int only = -2, index; if (only == -2) only = Env("BW_ONLY", -1);  // for finding a bad region
  for (u32 i = 0; i < n; ++i) { hot[i]->asked = 1; if (only < 0 || index++ == only) asked += Request(m, hot[i]); }
  if (!(n = asked)) return;
  t[0] = Now();
  // The same requests give the same code, so a later run can use it again.
  u64 key = 0xcbf29ce484222325; bool reused = true;
  for (weval_req_t *q = weval_req_pending_head; q; q = q->next) {
    key = (key ^ (uintptr_t)q->specialized) * 0x100000001b3;
    for (u32 i = 0; i + 8 <= q->arglen; i += 8) key = (key ^ *(u64 *)(q->argbuf + i)) * 0x100000001b3, key ^= key >> 29;
  }
  key &= 0x7fffffffffffffff; ++g_round;
#define NAME(what) snprintf(a, sizeof a, "/host/" what ".%llu", (unsigned long long)key)
  t[1] = t[0];
  if (NAME("done"), access(a, F_OK)) {
    reused = false;
    NAME("mem");
    if (weval_write_memory(a)) { perror(a); return; }
    t[1] = Now();
    NAME("req"); close(open(a, O_CREAT | O_WRONLY, 0600));
    NAME("done");
    while (access(a, F_OK)) usleep(300);
  }
  t[2] = Now();
  NAME("addrs"); strcpy(b, a); NAME("chunk");
  int got = weval_load_chunk(a, b);
  if (got < 0) perror("tmap");
  t[3] = Now();
  if (!g_ready) g_ready = t[3];
  if (g_stats) fprintf(stderr, "bw: round %u%s at %.0f ms after %llu instructions: asked %u (%u instructions), got %d; memory %.0f ms (%u MB), weval %.0f ms, load %.0f ms\n", g_round, reused ? " (reused)" : "", t[0] - g_t0,
      (unsigned long long)g_interp, n, g_total, got, t[1] - t[0], (u32)(__builtin_wasm_memory_size(0) / 16), t[2] - t[1], t[3] - t[2]);
}
static void Seen(struct Machine *m, u64 ip, u64 to) {
  u32 j = ip & 4095, i;
  if (g_jumps[j].ip != ip) { if (g_jumps[j].ip) return; g_jumps[j].ip = ip; }
  for (i = 0; i < TARGETS && g_jumps[j].to[i] && g_jumps[j].to[i] != to; ++i) {}
  if (i < TARGETS) g_jumps[j].to[i] = to;
}
// Runs one piece of the guest: a compiled region, or an instruction.
void Step(struct Machine *m) {
  u64 ip = m->ip, to; struct Spot *s;
  if (UNLIKELY(atomic_load_explicit(&m->attention, memory_order_relaxed))) { CheckForSignals(m); return; }
  ++g_interp;
  StockExecute(m);
  to = m->ip;
  if (LIKELY(to - ip - 1 < 15)) return;
  // A jump back, a call, or anything else that goes far.
  if (Mopcode(m->xedd->op.rde) == 0xff && ModrmReg(m->xedd->op.rde) == 4) Seen(m, ip, to);
  s = Find(to);
  if (!s->ip) { if (g_spots > SPOTS / 2) return; ++g_spots; s->ip = to; }
  ++s->count;
  { u32 op = Mopcode(m->xedd->op.rde); s->called |= op == 0xe8 || (op == 0xff && ModrmReg(m->xedd->op.rde) == 2); }
}
FI bool Enter(struct Machine *m) {
  struct Spot *s = Find(m->ip);
  if (!s->run) return false;
  ++g_calls;
  s->run(m, s->code, 0);
  m->oplen = 0;
  if (m->ip == s->ip) Step(m);  // it can't get past its first instruction
  return true;
}
__attribute__((noinline)) bool CallGuest(struct Machine *m, u64 next) {
  u64 want = *(u64 *)m->sp + 8;
  if (g_depth > 100) return false;
  ++g_depth;
  while (m->ip != next || *(u64 *)m->sp != want) {
    if (m->attention || !Enter(m)) Step(m);
  }
  --g_depth;
  return true;
}
// Takes the place of Blink's main loop.
void NewActor(struct Machine *) __asm__("Actor");
void NewActor(struct Machine *m) {
  g_machine = m;
  if (g_on < 0) { Init(); if (g_stats) atexit(JitStats); }
  g_depth = 0;
  for (;;) {
    if (g_on) {
      if (!m->attention && Enter(m)) continue;
      if (g_interp >= g_next_try && g_round < g_rounds) Compile(m);
    }
    Step(m);
  }
}
