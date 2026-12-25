// Finds hot code of the guest while it's interpreted, has weval compile it, and runs it.
#include <stdatomic.h>
typedef void (*nexgen_f)(struct Machine *, u64, i64, u64);
nexgen_f StockGetOpForRde(u64) __asm__("GetOpForRde");
void StockExecute(struct Machine *) __asm__("ExecuteInstruction");
#define TARGETS 8
// One instruction of a region. The numbers are of others in it, or -1.
struct Dec {
  u64 rde; i64 disp; u64 uimm0; u64 ip;
  i32 next, taken;
  i32 targets[TARGETS]; u64 target_ip[TARGETS];  // where an indirect jump has gone
};
typedef void (*hook_f)(struct Machine *, const struct Dec *, u32);
struct Spot {  // a place that code jumps or calls to
  u64 ip;
  hook_f run;
  const struct Dec *code;
  u32 count; u8 asked, called;
};
#define SPOTS 65536
extern struct Spot g_spot[SPOTS];
extern u64 g_slow, g_interp;
__attribute__((always_inline)) static inline struct Spot *Find(u64 ip) {
  u32 i = (ip ^ ip >> 16) & (SPOTS - 1);
  while (g_spot[i].ip != ip && g_spot[i].ip) i = (i + 1) & (SPOTS - 1);
  return &g_spot[i];
}
bool CallGuest(struct Machine *, u64);
void Step(struct Machine *);
