// One generic interpreter function made of Blink's own handlers, for weval to specialise.
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "names.h"
#include "blink/builtin.h"
#include "blink/endian.h"
#include "blink/machine.h"
#include "blink/modrm.h"
#include "blink/rde.h"
#include "blink/x86.h"
#include "blink/alu.h"
#include "blink/likely.h"
#include "weval.h"
#include "blink/macros.h"
static __attribute__((always_inline)) inline u32 GetFlags(struct Machine *);
#pragma clang attribute push(__attribute__((always_inline)), apply_to = function)
#include "gen/flags.h"
#pragma clang attribute pop

#ifndef THROUGH
#define THROUGH 0  // 1: registers also go to struct Machine as they are written
#endif
#ifndef LAZY
#define LAZY 0  // 1: keep the last operation and its operands, and work out flags when read
#endif

#define FI static __attribute__((always_inline)) inline
#define INLINE __attribute__((always_inline)) inline

// Virtual registers: 0 to 15 are x86's.
enum { VFLAGS = 16, VIP, VMACHINE, VISREG, VKIND, VX, VY };
#define V(i) weval_read_reg(i)
#define SETV(i, x) weval_write_reg(i, x)

FI u64 *RegSlotOf(const u8 *p) { return (u64 *)((uintptr_t)p & -8); }
FI u32 RegIndex(const u8 *p) {
  return ((u32)(uintptr_t)p - (u32)V(VMACHINE) - (u32)offsetof(struct Machine, weg)) >> 3;
}
#define RegShift(p) (((u32)(uintptr_t)(p)&7) * 8)
FI void SetReg(const u8 *p, u64 x) {
  SETV(RegIndex(p), x);
  if (THROUGH) *RegSlotOf(p) = x;
}
FI bool IsRegisterOperand(void) { return V(VISREG); }
FI u64 WGet64(const u8 *p) { return V(RegIndex(p)); }
FI u32 WGet32(const u8 *p) { return V(RegIndex(p)) >> RegShift(p); }
FI u16 WGet16(const u8 *p) { return V(RegIndex(p)); }
FI u8 WGet8(const u8 *p) { return V(RegIndex(p)) >> RegShift(p); }
FI void WPut64(u8 *p, u64 x) { SetReg(p, x); }
FI void WPut32(u8 *p, u32 x) { SetReg(p, (V(RegIndex(p)) & ~(0xffffffffull << RegShift(p))) | (u64)x << RegShift(p)); }
FI void WPut16(u8 *p, u16 x) { SetReg(p, (V(RegIndex(p)) & ~0xffffull) | x); }
FI void WPut8(u8 *p, u8 x) {
  SetReg(p, (V(RegIndex(p)) & ~(0xffull << RegShift(p))) | (u64)x << RegShift(p));
}
// Blink reads other memory with these; only registers go through weval.
FI u8 Raw8(const u8 *p) { return Get8(p); }
FI void Sto8(u8 *p, u8 x) { Put8(p, x); }
FI u16 Raw16(const u8 *p) { return Get16(p); }
FI void Sto16(u8 *p, u16 x) { Put16(p, x); }
FI u32 Raw32(const u8 *p) { return Get32(p); }
FI void Sto32(u8 *p, u32 x) { Put32(p, x); }
FI u64 Raw64(const u8 *p) { return Get64(p); }
FI void Sto64(u8 *p, u64 x) { Put64(p, x); }
#undef Read8
#undef Write8
#define Read8 Raw8
#define Write8 Sto8
#undef Read16
#undef Write16
#define Read16 Raw16
#define Write16 Sto16
#undef Read32
#undef Write32
#define Read32 Raw32
#define Write32 Sto32
#undef Read64
#undef Write64
#define Read64 Raw64
#define Write64 Sto64
#define Get64 WGet64
#define Get32 WGet32
#define Get16 WGet16
#define Get8 WGet8
#define Put64 WPut64
#define Put32 WPut32
#define Put16 WPut16
#define Put8 WPut8

FI u64 GetVip(struct Machine *m) { return V(VIP); }
FI void SetVip(struct Machine *m, u64 ip) { SETV(VIP, ip); }
// Data and stack segments start at zero in long mode.
#define SegBase(m, s) 0
#undef AddrByteReg
#define AddrByteReg(m, k) \
  (m->beg + ((k)&16 ? ((k)&15) * 8 : ((k)&3) * 8 + (((k)&4) >> 2)))

enum { KIND_WORD, KIND_ADD, KIND_SUB, KIND_LOGIC };
#define KIND(op, log2) ((op) << 2 | (log2))
#define TOP(l) ((8 << (l)) - 1)
FI u64 Trunc(u64 x, int l) { return l == 3 ? x : x & ((1ull << (8 << l)) - 1); }
// The flags of an operation, in the format of m->flags.
FI u32 WorkOutFlags(u32 old, u32 kind, u64 x, u64 y) {
  u64 z;
  bool cf = 0, of = 0, af = 0;
  int l = kind & 3;
  if (kind >> 2 == KIND_WORD) return old;
  if (kind >> 2 == KIND_ADD) {
    z = Trunc(x + y, l);
    cf = z < y;
    af = (z & 15) < (y & 15);
    of = ((z ^ x) & (z ^ y)) >> TOP(l) & 1;
  } else if (kind >> 2 == KIND_SUB) {
    z = Trunc(x - y, l);
    cf = x < y;
    af = (x & 15) < (z & 15);
    of = ((x ^ y) & (z ^ x)) >> TOP(l) & 1;
  } else {
    z = x;
  }
  return (old & ~(CF | ZF | SF | OF | AF | 0xFF000000u)) | (u32)(z >> TOP(l) & 1) << FLAGS_SF |
         cf << FLAGS_CF | !z << FLAGS_ZF | of << FLAGS_OF | af << FLAGS_AF | (u32)(z & 0xFF) << 24;
}
__attribute__((noinline)) u32 ColdFlags(u32 old, u32 kind, u64 x, u64 y) {
  return WorkOutFlags(old, kind, x, y);
}
__attribute__((noinline)) void StoreFlags(struct Machine *m, u32 old, u32 kind, u64 x, u64 y) {
  m->flags = WorkOutFlags(old, kind, x, y);
}
FI u32 GetFlags(struct Machine *m) {
  if (LAZY) return V(VKIND) ? ColdFlags(V(VFLAGS), V(VKIND), V(VX), V(VY)) : V(VFLAGS);
  return V(VFLAGS);
}
// The flags that arithmetic doesn't change.
FI u32 OtherFlags(struct Machine *m) { return V(VFLAGS); }
FI void SetFlags(struct Machine *m, u32 f) {
  SETV(VFLAGS, f);
  if (LAZY) SETV(VKIND, 0);
}

// Puts everything back in struct Machine, for code that isn't specialised.
FI void Sync(struct Machine *m) {
  if (!THROUGH) {
#define S(i) *(u64 *)m->weg[i] = V(i);
    S(0) S(1) S(2) S(3) S(4) S(5) S(6) S(7) S(8) S(9) S(10) S(11) S(12) S(13) S(14) S(15)
#undef S
  }
  if (LAZY) StoreFlags(m, V(VFLAGS), V(VKIND), V(VX), V(VY));
  else m->flags = V(VFLAGS);
  m->ip = V(VIP);
}
FI void Reload(struct Machine *m) {
#define L(i) SETV(i, *(u64 *)m->weg[i]);
  L(0) L(1) L(2) L(3) L(4) L(5) L(6) L(7) L(8) L(9) L(10) L(11) L(12) L(13) L(14) L(15)
#undef L
  SetFlags(m, m->flags);
}

// The page the address is on, if its translation is cached and allows the access.
#ifdef FLAT  // guest memory is one block, so an address is checked and moved; nothing is looked up
#define FLAT_SIZE (48u << 20)
_Alignas(4096) u8 g_flat[FLAT_SIZE];
FI u8 *CachedAddress(struct Machine *m, i64 v, u32 n, u64 need) {
  return LIKELY((u64)v <= FLAT_SIZE - 8) ? g_flat + (u32)v : 0;
}
#define CachedAddress_ unused
#endif
#ifndef CachedAddress_
#define CachedAddress_ CachedAddress
#endif
FI u8 *CachedAddress_(struct Machine *m, i64 v, u32 n, u64 need) {
  u32 off = (u32)v & 4095;
  struct MachineTlb *t = &m->tlb[(u32)(v >> 12) & (ARRAYLEN(m->tlb) - 1)];
  if (LIKELY((off <= 4096 - n) & (t->page == (v & -4096)) & !m->invalidated)) {
    u64 e = t->entry;
    if (LIKELY((e & (need | PAGE_V)) == (need | PAGE_V))) return FindHostPage(e) + off;
  }
  return 0;
}
u8 *StockReserveAddress(struct Machine *, i64, size_t, bool) __asm__("ReserveAddress");
u8 *StockAccessRam(struct Machine *, i64, size_t, void *[2], u8 *, bool) __asm__("AccessRam");
void StockEndStore(struct Machine *, i64, size_t, void *[2], u8 *) __asm__("EndStore");
void StockCommitStash(struct Machine *) __asm__("CommitStash");
FI u8 *WReserveAddress(struct Machine *m, i64 v, size_t n, bool writable) {
  u8 *p = CachedAddress(m, v, n, writable ? PAGE_U | PAGE_RW : PAGE_U);
  if (UNLIKELY(!p)) {
    Sync(m);
    p = StockReserveAddress(m, v, n, writable);
  }
  return p;
}
FI u8 *WAccessRam(struct Machine *m, i64 v, size_t n, void *q[2], u8 *b, bool copy) {
  u8 *p = CachedAddress(m, v, n, copy ? PAGE_U : PAGE_U | PAGE_RW);
  if (UNLIKELY(!p)) {
    Sync(m);
    p = StockAccessRam(m, v, n, q, b, copy);
  }
  return p;
}
FI void WEndStore(struct Machine *m, i64 v, size_t n, void *q[2], u8 *b) {
#ifndef FLAT
  if (UNLIKELY(((u32)v & 4095) + n > 4096)) StockEndStore(m, v, n, q, b);
#endif
}
#define ReserveAddress WReserveAddress
#define AccessRam WAccessRam
#define EndStore WEndStore

FI i64 AluCall(int op, struct Machine *m, u64 x, u64 y);
FI bool CcCall(int cc, struct Machine *m);

#pragma clang attribute push(__attribute__((always_inline)), apply_to = function)
#include "gen/flags.c"
#include "gen/alu.c"
#pragma clang attribute pop

#define Not8(m, x, y) ((u8)~(x))
#define Not16(m, x, y) ((u16)~(x))
#define Not32(m, x, y) ((u32)~(x))
#define Not64(m, x, y) (~(x))
FI i64 EagerAlu(int op, struct Machine *m, u64 x, u64 y) {
  switch (op) {
#define ONE(i, F) case i: return F(m, x, y);
#define ROW(i, F) ONE(i * 4, F##8) ONE(i * 4 + 1, F##16) ONE(i * 4 + 2, F##32) ONE(i * 4 + 3, F##64)
    ROW(0, Add) ROW(1, Or) ROW(2, Adc) ROW(3, Sbb) ROW(4, And) ROW(5, Sub) ROW(6, Xor) ROW(7, Sub)
    ROW(8, Not) ROW(9, Neg) ROW(10, Inc) ROW(11, Dec)
    ROW(16, Rol) ROW(17, Ror) ROW(18, Rcl) ROW(19, Rcr) ROW(20, Shl) ROW(21, Shr) ROW(22, Shl) ROW(23, Sar)
  }
  __builtin_unreachable();
}
FI i64 AluCall(int op, struct Machine *m, u64 x, u64 y) {
  int l = op & 3, kind = 0;
  u64 z = 0;
  if (LAZY) {
    x = Trunc(x, l), y = op < 32 ? Trunc(y, l) : y;
    switch (op >> 2) {
      case 0: kind = KIND_ADD, z = x + y; break;
      case 5: case 7: kind = KIND_SUB, z = x - y; break;
      case 1: kind = KIND_LOGIC, z = x | y; break;
      case 4: kind = KIND_LOGIC, z = x & y; break;
      case 6: kind = KIND_LOGIC, z = x ^ y; break;
    }
    if (kind) {
      z = Trunc(z, l);
      SETV(VKIND, KIND(kind, l));
      SETV(VX, kind == KIND_LOGIC ? z : x);
      SETV(VY, kind == KIND_LOGIC ? 0 : y);
      return z;
    }
  }
  return EagerAlu(op, m, x, y);
}
FI i64 Sext(u64 x, int l) { return l == 3 ? (i64)x : l == 2 ? (i32)x : l == 1 ? (i16)x : (i8)x; }
FI bool CcCall(int cc, struct Machine *m) {
  bool r = 0;
  if (LAZY) {
    u32 kind = V(VKIND);
    int l = kind & 3;
    u64 x = V(VX), y = V(VY);
    if (kind >> 2 == KIND_SUB || kind >> 2 == KIND_LOGIC) {  // logic is a comparison with 0
      switch (cc >> 1) {
        case 1: r = x < y; goto done;
        case 2: r = x == y; goto done;
        case 3: r = x <= y; goto done;
        case 4: r = Sext(Trunc(x - y, l), l) < 0; goto done;
        case 6: r = Sext(x, l) < Sext(y, l); goto done;
        case 7: r = Sext(x, l) <= Sext(y, l); goto done;
      }
    } else if (kind >> 2 == KIND_ADD) {
      u64 z = Trunc(x + y, l);
      switch (cc >> 1) {
        case 1: r = z < y; goto done;
        case 2: r = !z; goto done;
        case 4: r = Sext(z, l) < 0; goto done;
      }
    }
  }
  {
    u32 f = GetFlags(m);
    switch (cc >> 1) {
      case 0: r = GetFlag(f, FLAGS_OF); break;
      case 1: r = GetFlag(f, FLAGS_CF); break;
      case 2: r = GetFlag(f, FLAGS_ZF); break;
      case 3: r = IsBelowOrEqual(m); break;
      case 4: r = GetFlag(f, FLAGS_SF); break;
      case 5: r = GetFlag(f, FLAGS_PF); break;
      case 6: r = IsLess(m); break;
      case 7: r = IsLessOrEqual(m); break;
    }
  }
done:
  return r ^ (cc & 1);
}

#pragma clang attribute push(__attribute__((always_inline)), apply_to = function)
#include "gen/bus.c"
#include "gen/modrm.c"
#include "gen/address.c"
#include "gen/alu1.c"
#include "gen/alu2.c"
#include "gen/alui.c"
#include "gen/stack.c"
#include "gen/machine.c"
#pragma clang attribute pop

#define TARGETS 8
struct Dec { u64 rde; i64 disp; u64 uimm0; u32 targets[TARGETS]; u64 pad; };  // where an indirect jump has gone

nexgen32e_f StockGetOpForRde(u64) __asm__("GetOpForRde");
__attribute__((noinline)) bool SlowOp(struct Machine *m, u64 rde, i64 disp, u64 uimm0, u64 next) {
  StockGetOpForRde(rde)(m, rde, disp, uimm0);
  if (m->stashaddr) StockCommitStash(m);
  return m->ip == next;
}

typedef void (*hook_f)(struct Machine *, const struct Dec *, u32, u64, u32);
#define TEXT 65536
u64 g_base; u32 g_size;
struct Dec g_code[TEXT];
hook_f g_hook[TEXT];
bool g_hooks_on;
FI hook_f Hook(u64 ip) { return g_hooks_on && ip - g_base < g_size ? g_hook[ip - g_base] : 0; }
__attribute__((noinline)) bool CallGuest(struct Machine *m, u64 next) {
  hook_f h = Hook(m->ip);
  if (h) h(m, g_code, m->ip - g_base, g_base, g_size);
  return m->ip == next;
}

// LLVM may send exits through the loop's head, so they need a context of their own.
#define LEAVE_(n) { weval_update_context(-1 - n); __asm__ volatile("# leave " #n); }
#define LEAVE__(n) LEAVE_(n)
#define LEAVE LEAVE__(__COUNTER__)
// Stops the compiler from using the compared value in place of the constant it equals.
FI u64 Hide(u64 x) { __asm__("" : "+r"(x)); return x; }
#define NEXT(ip_) { u64 to = (ip_); SetVip(m, to); pc = (u32)(to - base); weval_update_context(pc); }

__attribute__((flatten, noinline)) void Run(struct Machine *m, const struct Dec *code, u32 pc, u64 base, u32 size) {
  weval_push_context(pc);
  SETV(VMACHINE, (uintptr_t)m);
  SETV(VKIND, 0); SETV(VX, 0); SETV(VY, 0);
  Reload(m);
  SetVip(m, base + pc);
  for (;;) {
    const struct Dec *d = &code[pc];
    u64 rde = d->rde, uimm0 = d->uimm0;
    i64 disp = d->disp;
    u32 op = Mopcode(rde);
    u64 next;
    if (!Oplength(rde)) { LEAVE; goto out; }
    next = GetVip(m) + Oplength(rde);
    SetVip(m, next);
    SETV(VISREG, IsModrmRegister(rde));
#define ALU(o) case o: OpAlub(A); break; case o + 1: OpAluw(A); break; \
    case o + 2: case o + 3: OpAluFlip(A); break; case o + 4: case o + 5: OpAluAxImm(A); break;
    switch (op) {
      ALU(0x00) ALU(0x08) ALU(0x10) ALU(0x18) ALU(0x20) ALU(0x28) ALU(0x30)
      case 0x38: case 0x39: OpAluCmp(A); break;
      case 0x3a: case 0x3b: OpAluFlipCmp(A); break;
      case 0x3c: case 0x3d: OpCmpAxImm(A); break;
      case 0x50 ... 0x57: OpPushZvq(A); break;
      case 0x58 ... 0x5f: OpPopZvq(A); break;
      case 0x63: OpMovslGdqpEd(A); break;
      case 0x68: case 0x6a: OpPushImm(A); break;
      case 0x70 ... 0x7f: case 0x180 ... 0x18f:
        if (disp < 0 && UNLIKELY(m->attention)) { SetVip(m, next - Oplength(rde)); { LEAVE; goto out; } }
        if (CcCall(op & 15, m)) {
          NEXT(next + disp);
          __asm__ volatile("# taken" ::"r"(1));
        } else {
          NEXT(next);
          __asm__ volatile("# not taken" ::"r"(2));
        }
        continue;
      case 0x80: case 0x81: case 0x83: OpAlui(A); break;
      case 0x84: case 0x85: OpAluTest(A); break;
      case 0x88: OpMovEbGb(A); break;
      case 0x89: OpMovEvqpGvqp(A); break;
      case 0x8a: OpMovGbEb(A); break;
      case 0x8b: OpMovGvqpEvqp(A); break;
      case 0x8d: OpLeaGvqpM(A); break;
      case 0x90: case 0x11e: case 0x11f: break;
      case 0xa8: case 0xa9: OpTestAxImm(A); break;
      case 0xb0 ... 0xb7: OpMovZbIb(A); break;
      case 0xb8 ... 0xbf: OpMovZvqpIvqp(A); break;
      case 0xc0: OpBsubiImm(A); break;
      case 0xc1: OpBsuwiImm(A); break;
      case 0xd0: OpBsubi1(A); break;
      case 0xd1: OpBsuwi1(A); break;
      case 0xd2: OpBsubiCl(A); break;
      case 0xd3: OpBsuwiCl(A); break;
      case 0xc3: OpRet(A); { LEAVE; goto out; }
      case 0xc6: case 0xc7: OpMovImm(A); break;
      case 0xe8:
        OpCallJvds(A);
        Sync(m);
        if (!CallGuest(m, next)) { LEAVE; return; }
        Reload(m);
        SetVip(m, next);
        break;
      case 0xe9: case 0xeb:
        if (disp < 0 && UNLIKELY(m->attention)) { SetVip(m, next - Oplength(rde)); { LEAVE; goto out; } }
        NEXT(next + disp);
        continue;
      case 0xf6: case 0xf7:
        if (ModrmReg(rde) < 2) { OpTest(A); break; }
        if (op == 0xf7 && ModrmReg(rde) == 2) { OpNotEvqp(A); break; }
        if (op == 0xf7 && ModrmReg(rde) == 3) { OpNegEvqp(A); break; }
        goto slow;
      case 0xff:
        if (ModrmReg(rde) == 0) { OpIncEvqp(A); break; }
        if (ModrmReg(rde) == 1) { OpDecEvqp(A); break; }
        if (ModrmReg(rde) == 4) {
          u64 to;
          OpJmpEq(A);
          to = GetVip(m);
#define TARGET(i) if (d->targets[i] && to == Hide(base + d->targets[i])) { \
            SetVip(m, base + d->targets[i]); pc = d->targets[i]; weval_update_context(pc); \
            __asm__ volatile("# target " #i); continue; }
          TARGET(0) TARGET(1) TARGET(2) TARGET(3) TARGET(4) TARGET(5) TARGET(6) TARGET(7)
          { LEAVE; goto out; }
        }
        goto slow;
      case 0x140 ... 0x149: case 0x14c ... 0x14f: OpCmov(A); break;
      case 0x190 ... 0x199: case 0x19c ... 0x19f: OpSetcc(A); break;
      case 0x1af:
        if (Rexw(rde) || Osz(rde)) goto slow;
        {
          i64 r = (i64)(i32)ReadMemory(rde, GetModrmRegisterWordPointerReadOszRexw(A)) *
                  (i32)ReadRegister(rde, RegRexrReg(m, rde));
          u32 o = r != (i32)r;
          WriteRegister(rde, RegRexrReg(m, rde), (u32)r);
          SetFlags(m, SetFlag(SetFlag(GetFlags(m), FLAGS_CF, o), FLAGS_OF, o));
        }
        break;
      case 0x1b6: OpMovzbGvqpEb(A); break;
      case 0x1b7: OpMovzwGvqpEw(A); break;
      case 0x1be: OpMovsbGvqpEb(A); break;
      case 0x1bf: OpMovswGvqpEw(A); break;
      case 0x1c8 ... 0x1cf: OpBswapZvqp(A); break;
      default:
      slow:
        Sync(m);
        if (!SlowOp(m, rde, disp, uimm0, next)) { LEAVE; return; }
        Reload(m);
        SetVip(m, next);
        break;
    }
    if (!IsModrmRegister(rde) && UNLIKELY(m->stashaddr)) StockCommitStash(m);
    NEXT(next);
  }
out:
  Sync(m);
}
#undef ReserveAddress
#undef AccessRam
#undef EndStore

// Set up and drive it.
WEVAL_DEFINE_GLOBALS()
WEVAL_DEFINE_TARGET(1, Run)
#define EXPORT(n) __attribute__((export_name(#n)))
struct System *NewSystem(struct XedMachineMode);
void StockExecute(struct Machine *) __asm__("ExecuteInstruction");
struct System *s;
struct Machine *g_m;
EXPORT(setup) void setup(void) {
  struct XedMachineMode mode = {XED_MODE_LONG, XED_GEN_MODE_PROTECTED};
  extern void InitMap(void) __asm__("InitMap");
  s = NewSystem((struct XedMachineMode)XED_MACHINE_MODE_LONG);
  extern u64 AllocatePageTable(struct System *);
  s->cr3 = AllocatePageTable(s);
  g_m = NewMachine(s, 0);
  g_m->canhalt = true;
}
EXPORT(map) int map(u32 va, u32 n) {
  return ReserveVirtual(s, va, n, PAGE_U | PAGE_RW, -1, 0, false, true) == (i64)-1;
}
EXPORT(host) u8 *host(u32 va) {
#ifdef FLAT
  return g_flat + va;
#endif
  return SpyAddress(g_m, va);
}
int StockDecode(struct XedDecodedInst *, const void *, size_t, u64) __asm__("DecodeInstruction");
EXPORT(decode) int decode(u32 base, u32 size) {
  u32 i, n = 0;
  g_base = base, g_size = size;
  for (i = 0; i < size;) {
    struct XedDecodedInst x[1] = {0};
    u8 b[15];
    for (u32 k = 0; k < 15; ++k) b[k] = i + k < size ? *host(base + i + k) : 0x90;
    if (StockDecode(x, b, 15, XED_MODE_LONG) || !x->length) { ++i; continue; }
    g_code[i] = (struct Dec){.rde = x->op.rde, .disp = x->op.disp, .uimm0 = x->op.uimm0};
    i += Oplength(x->op.rde), ++n;
  }
  return n;
}
static u32 *Arg(u32 *p, u32 ty, u64 x) { p[0] = 1, p[1] = ty; memcpy(p + 2, &x, 8); return p + 4; }
EXPORT(request) void request(u32 entry, u32 lo, u32 size) {
  // Only this function's instructions are given; anything else leaves the loop.
  u32 len = g_size * sizeof(struct Dec), total = 16 * 5 + len;
  u8 *buf = calloc(1, total);
  u32 *p = Arg((u32 *)buf, weval_req_arg_i32, (uintptr_t)g_m);
  p[0] = 1, p[1] = weval_req_arg_buffer, p[2] = len, p[3] = len;
  memcpy((u8 *)(p + 4) + lo * sizeof(struct Dec), g_code + lo, size * sizeof(struct Dec));
  p = (u32 *)((u8 *)(p + 4) + len);
  p = Arg(p, weval_req_arg_i32, entry);
  p = Arg(p, weval_req_arg_i64, g_base);
  p = Arg(p, weval_req_arg_i32, g_size);
  weval_req_t *r = calloc(1, sizeof *r);
  r->func = (weval_func_t)Run, r->argbuf = buf, r->arglen = total, r->user_id = entry;
  r->specialized = (weval_func_t *)&g_hook[entry];
  weval_request(r);
}
EXPORT(hooks) void hooks(int on) { g_hooks_on = on; }
u64 g_steps;
static void Seen(struct Dec *d, u32 to) {
  int i;
  for (i = 0; i < TARGETS && d->targets[i] && d->targets[i] != to; ++i) {}
  if (i < TARGETS) d->targets[i] = to;
}
EXPORT(call) u64 call(u32 fn, u32 sp, u64 a, u64 b, u64 c, u64 d) {
  struct Machine *m = g_m;
  u64 back = 0x1000;
  *(u64 *)host(sp - 8) = back;
  *(u64 *)m->sp = sp - 8;
  *(u64 *)m->di = a, *(u64 *)m->si = b, *(u64 *)m->dx = c, *(u64 *)m->cx = d;
  m->ip = fn;
  while (m->ip != back) {
    hook_f h = Hook(m->ip);
    if (h) h(m, g_code, m->ip - g_base, g_base, g_size);
    else {
      struct Dec *d = m->ip - g_base < g_size ? &g_code[m->ip - g_base] : 0;
      ++g_steps, StockExecute(m);
      if (d && Mopcode(d->rde) == 0xff && ModrmReg(d->rde) == 4) Seen(d, m->ip - g_base);
    }
  }
  return *(u64 *)m->ax;
}
EXPORT(steps) u64 steps(void) { u64 n = g_steps; g_steps = 0; return n; }

// A bump allocator and the parts of string.h that the objects call.
extern u8 __heap_base[];
static uintptr_t g_top;
void *malloc(size_t n) {
  if (!g_top) g_top = (uintptr_t)__heap_base;
  uintptr_t p = (g_top + 16 + 15) & -16;
  g_top = p + n;
  while (g_top > __builtin_wasm_memory_size(0) * 65536)
    if (__builtin_wasm_memory_grow(0, 256) == (size_t)-1) return 0;
  ((size_t *)p)[-1] = n;
  return (void *)p;
}
void free(void *p) {}
void *calloc(size_t a, size_t b) { return memset(malloc(a * b), 0, a * b); }
void *realloc(void *p, size_t n) {
  void *q = malloc(n);
  size_t o = p ? ((size_t *)p)[-1] : 0;
  return memcpy(q, p, o < n ? o : n);
}
int posix_memalign(void **out, size_t al, size_t n) { *out = (void *)(((uintptr_t)malloc(n + al) + al - 1) & -al); return 0; }
void *memcpy(void *restrict d, const void *restrict s, size_t n) { u8 *a = d; const u8 *b = s; __asm__(""); while (n--) { *a++ = *b++; __asm__(""); } return d; }
void *memset(void *d, int c, size_t n) { u8 *a = d; while (n--) { *a++ = c; __asm__(""); } return d; }
int memcmp(const void *x, const void *y, size_t n) { const u8 *a = x, *b = y; for (; n--; a++, b++) if (*a != *b) return *a - *b; return 0; }
void *aligned_alloc(size_t al, size_t n) { void *p; posix_memalign(&p, al, n); return p; }
int bcmp(const void *a, const void *b, size_t n) { return memcmp(a, b, n); }
