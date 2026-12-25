// One generic interpreter function made of Blink's own handlers, for weval to specialise. Flags are
// kept as the last operation and its operands, and worked out when something reads them.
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


#define FI static __attribute__((always_inline)) inline
#define INLINE __attribute__((always_inline)) inline

// Virtual registers: 0 to 15 are x86's.
enum { VFLAGS = 16, VIP, VMACHINE, VISREG, VKIND, VX, VY, VOPLEN };
#define V(i) weval_read_reg(i)
#define SETV(i, x) weval_write_reg(i, x)

FI u32 RegIndex(const u8 *p) {
  return ((u32)(uintptr_t)p - (u32)V(VMACHINE) - (u32)offsetof(struct Machine, weg)) >> 3;
}
#define RegShift(p) (((u32)(uintptr_t)(p)&7) * 8)
FI void SetReg(const u8 *p, u64 x) {
  SETV(RegIndex(p), x);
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
  return V(VKIND) ? ColdFlags(V(VFLAGS), V(VKIND), V(VX), V(VY)) : V(VFLAGS);
}
// The flags that arithmetic doesn't change.
FI u32 OtherFlags(struct Machine *m) { return V(VFLAGS); }
FI void SetFlags(struct Machine *m, u32 f) {
  SETV(VFLAGS, f);
  SETV(VKIND, 0);
}

// Puts everything back in struct Machine, for code that isn't specialised.
FI void Sync(struct Machine *m) {
#define S(i) *(u64 *)m->weg[i] = V(i);
  S(0) S(1) S(2) S(3) S(4) S(5) S(6) S(7) S(8) S(9) S(10) S(11) S(12) S(13) S(14) S(15)
#undef S
  StoreFlags(m, V(VFLAGS), V(VKIND), V(VX), V(VY));
  m->ip = V(VIP);
  m->oplen = V(VOPLEN);
}
FI void Reload(struct Machine *m) {
#define L(i) SETV(i, *(u64 *)m->weg[i]);
  L(0) L(1) L(2) L(3) L(4) L(5) L(6) L(7) L(8) L(9) L(10) L(11) L(12) L(13) L(14) L(15)
#undef L
  SetFlags(m, m->flags);
}

// The page the address is on, if its translation is cached and allows the access.
FI u8 *CachedAddress(struct Machine *m, i64 v, u32 n, u64 need) {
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
  if (UNLIKELY(((u32)v & 4095) + n > 4096)) StockEndStore(m, v, n, q, b);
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
  return EagerAlu(op, m, x, y);
}
FI i64 Sext(u64 x, int l) { return l == 3 ? (i64)x : l == 2 ? (i32)x : l == 1 ? (i16)x : (i8)x; }
FI bool CcCall(int cc, struct Machine *m) {
  bool r = 0;
  {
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

#include "jit.h"

__attribute__((noinline)) bool SlowOp(struct Machine *m, u64 rde, i64 disp, u64 uimm0, u64 next) {
  ++g_slow;
  StockGetOpForRde(rde)(m, rde, disp, uimm0);
  if (m->stashaddr) StockCommitStash(m);
  m->oplen = 0;
  return m->ip == next;
}
FI void Imul(P, u64 x, u64 y) {
  i64 z;
  bool o;
  if (Rexw(rde)) {
    o = __builtin_mul_overflow((i64)x, (i64)y, &z);
  } else {
    z = (i64)(i32)x * (i32)y;
    o = z != (i32)z;
    z = (u32)z;
  }
  Put64(RegRexrReg(m, rde), z);
  SetFlags(m, SetFlag(SetFlag(GetFlags(m), FLAGS_CF, o), FLAGS_OF, o));
}
FI void BitTest(P, u64 x, u64 bit) {
  int bits = Rexw(rde) ? 64 : Osz(rde) ? 16 : 32;
  SetFlags(m, SetFlag(GetFlags(m), FLAGS_CF, x >> (bit & (bits - 1)) & 1));
}
// LLVM may send exits through the loop's head, so they need a context of their own.
#define LEAVE_(n) { weval_update_context(-1 - n); __asm__ volatile("# leave " #n); }
#define LEAVE__(n) LEAVE_(n)
#define LEAVE LEAVE__(__COUNTER__)
// Stops the compiler from using the compared value in place of the constant it equals.
FI u64 Hide(u64 x) { __asm__("" : "+r"(x)); return x; }
// Goes to an instruction by its number. One that isn't in the region leaves it.
#define GO(i_, ip_) { i32 to = (i_); SetVip(m, (ip_)); if (to < 0) { LEAVE; goto out; } pc = to; weval_update_context(pc); }

__attribute__((flatten, noinline)) void Run(struct Machine *m, const struct Dec *code, u32 pc) {
  weval_push_context(pc);
  SETV(VMACHINE, (uintptr_t)m);
  SETV(VKIND, 0); SETV(VX, 0); SETV(VY, 0);
  Reload(m);
  SetVip(m, code[pc].ip);
  for (;;) {
    const struct Dec *d = &code[pc];
    u64 rde = d->rde, uimm0 = d->uimm0;
    i64 disp = d->disp;
    u32 op = Mopcode(rde);
    u64 next;
    next = d->ip + Oplength(rde);
    SETV(VOPLEN, Oplength(rde));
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
        if (disp < 0 && UNLIKELY(m->attention)) { SetVip(m, d->ip); { LEAVE; goto out; } }
        if (CcCall(op & 15, m)) {
          GO(d->taken, next + disp);
          __asm__ volatile("# taken" ::"r"(1));
        } else {
          GO(d->next, next);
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
      case 0x90:
        if (Rexb(rde)) OpXchgZvqp(A);
        break;
      case 0x91 ... 0x97: OpXchgZvqp(A); break;
      case 0x98:
        if (Rexw(rde)) Put64(m->ax, (i32)Get32(m->ax));
        else if (Osz(rde)) Put16(m->ax, (i8)Get8(m->ax));
        else Put64(m->ax, (u32)(i16)Get16(m->ax));
        break;
      case 0x99:
        if (Rexw(rde)) Put64(m->dx, (i64)Get64(m->ax) >> 63);
        else if (Osz(rde)) Put16(m->dx, (i16)Get16(m->ax) >> 15);
        else Put64(m->dx, (u32)((i32)Get32(m->ax) >> 31));
        break;
      case 0x69: case 0x6b:
        if (Osz(rde)) goto slow;
        Imul(A, uimm0, ReadMemory(rde, GetModrmRegisterWordPointerReadOszRexw(A)));
        break;
      case 0x1a3:  // bt %reg,%reg: with memory it reaches past the operand
        if (!IsModrmRegister(rde)) goto slow;
        BitTest(A, ReadRegister(rde, RegRexbRm(m, rde)), ReadRegister(rde, RegRexrReg(m, rde)));
        break;
      case 0x1ba:
        if (ModrmReg(rde) != 4) goto slow;
        BitTest(A, ReadMemory(rde, GetModrmRegisterWordPointerReadOszRexw(A)), uimm0);
        break;
      case 0x11e: case 0x11f: break;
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
        if (disp < 0 && UNLIKELY(m->attention)) { SetVip(m, d->ip); { LEAVE; goto out; } }
        GO(d->taken, next + disp);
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
#define TARGET(i) if (d->targets[i] >= 0 && to == Hide(d->target_ip[i])) { \
            SetVip(m, d->target_ip[i]); pc = d->targets[i]; weval_update_context(pc); \
            __asm__ volatile("# target " #i); continue; }
          TARGET(0) TARGET(1) TARGET(2) TARGET(3) TARGET(4) TARGET(5) TARGET(6) TARGET(7)
          { LEAVE; goto out; }
        }
        if (ModrmReg(rde) == 2) {  // an indirect call
          OpCallEq(A);
          Sync(m);
          if (!CallGuest(m, next)) { LEAVE; return; }
          Reload(m);
          SetVip(m, next);
          break;
        }
        goto slow;
      case 0xf4:  // hlt
      case 0x105:  // the main loop makes the system calls
        SetVip(m, d->ip);
        { LEAVE; goto out; }
      case 0x140 ... 0x149: case 0x14c ... 0x14f: OpCmov(A); break;
      case 0x190 ... 0x199: case 0x19c ... 0x19f: OpSetcc(A); break;
      case 0x1af:
        if (Osz(rde)) goto slow;
        Imul(A, ReadRegister(rde, RegRexrReg(m, rde)), ReadMemory(rde, GetModrmRegisterWordPointerReadOszRexw(A)));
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
    GO(d->next, next);
  }
out:
  Sync(m);
}
#undef ReserveAddress
#undef AccessRam
#undef EndStore

WEVAL_DEFINE_GLOBALS()
WEVAL_DEFINE_TARGET(1, Run)
#include "jit.c"
// The linker drops exports, so keep these alive for exports.py to add them.
void *volatile g_keep[] = {__weval_pending_head, __weval_is_wevaled, __weval_func_1};
