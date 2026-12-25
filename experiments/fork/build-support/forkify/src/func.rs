use crate::*;

#[derive(Clone, Copy)]
pub struct Opts { pub hot_only: bool, pub liveness: bool, pub fn_try: bool, pub kill_calls: bool }
#[derive(Default)]
pub struct Stats { pub sites: usize, pub pads: usize, pub saved: usize }

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind { Block, Loop, If, Try }
pub struct Ctl<'a> { kind: Kind, bt: WB, catches: Vec<wp::Catch>, body: Vec<Node<'a>>, els: Option<Vec<Node<'a>>> }
pub enum K<'a> { Op(Op<'a>), Site { id: u32, op: Op<'a>, ty: u32, direct: Option<u32> }, Ctl(Box<Ctl<'a>>) }
pub struct Node<'a> {
    id: usize, k: K<'a>,
    h: usize,                 // absolute operand height below the parameters
    params: Vec<ValType>, pushes: Vec<ValType>,
    under: Vec<(ValType, usize, usize)>, // this level's operands below the parameters: type, producer, result number
    lo: u32, hi: u32,         // sites inside: lo..hi
}
pub struct Parsed<'a> { params: Vec<ValType>, results: Vec<ValType>, locals: Vec<ValType>, body: Vec<Node<'a>>, nsites: u32 }

type Val = wp::FuncValidator<wp::ValidatorResources>;
struct P<'a, 'c, 'v> { v: &'v mut Val, ops: std::iter::Peekable<wp::OperatorsIteratorWithOffsets<'a>>, ctx: &'c Ctx, next: usize, sites: u32 }
enum Term { End, Else }

pub fn parse<'a>(v: &mut Val, b: &wp::FunctionBody<'a>, ctx: &Ctx, f: u32) -> Result<Parsed<'a>> {
    let ft = &ctx.types[ctx.func_ty[f as usize] as usize];
    let mut r = b.get_binary_reader();
    v.read_locals(&mut r)?;
    let np = ft.params().len();
    let locals = (np as u32..v.len_locals()).map(|i| v.get_local_type(i).unwrap()).collect();
    let mut p = P { v, ops: b.get_operators_reader()?.into_iter_with_offsets().peekable(), ctx, next: 0, sites: 0 };
    let (body, _) = p.seq(0)?;
    Ok(Parsed { params: ft.params().to_vec(), results: ft.results().to_vec(), locals, body, nsites: p.sites })
}
impl<'a> P<'a, '_, '_> {
    fn top(&self, n: usize) -> Vec<ValType> { (0..n).rev().map(|d| self.v.get_operand_type(d).flatten().unwrap_or(ValType::I32)).collect() }
    fn seq(&mut self, base: usize) -> Result<(Vec<Node<'a>>, Term)> {
        let mut out: Vec<Node> = vec![]; let mut stack: Vec<(ValType, usize, usize)> = vec![];
        for i in base..self.v.operand_stack_height() as usize { let _ = i; bail!("block parameters are not supported"); }
        loop {
            let (op, off) = self.ops.next().context("eof")??;
            match op { Op::End => { self.v.op(off, &op)?; return Ok((out, Term::End)) } Op::Else => { self.v.op(off, &op)?; return Ok((out, Term::Else)) } _ => {} }
            let (a, _) = op.operator_arity(&self.v.visitor(off)).with_context(|| format!("arity of {op:?}"))?;
            let a = a as usize; let height = self.v.operand_stack_height() as usize;
            let id = self.next; self.next += 1;
            let params = self.top(a); let h = height - a;
            let under = stack[..stack.len() - a].to_vec(); stack.truncate(under.len());
            let lo = self.sites;
            let ctl = match &op {
                Op::Block { blockty } => Some((Kind::Block, *blockty, vec![])), Op::Loop { blockty } => Some((Kind::Loop, *blockty, vec![])),
                Op::If { blockty } => Some((Kind::If, *blockty, vec![])), Op::TryTable { try_table } => Some((Kind::Try, try_table.ty, try_table.catches.clone())),
                Op::Try { .. } | Op::Catch { .. } | Op::Rethrow { .. } | Op::Delegate { .. } => bail!("legacy exception handling"),
                _ => None };
            let stop = matches!(op, Op::Br { .. } | Op::BrTable { .. } | Op::Return | Op::Unreachable | Op::Throw { .. } | Op::ThrowRef | Op::ReturnCall { .. } | Op::ReturnCallIndirect { .. });
            self.v.op(off, &op)?;
            let k = if let Some((kind, bt, catches)) = ctl {
                let (body, t) = self.seq(h)?;
                let els = if let Term::Else = t { Some(self.seq(h)?.0) } else { None };
                K::Ctl(Box::new(Ctl { kind, bt, catches, body, els }))
            } else {
                let site = match &op {
                    Op::Call { function_index: f } if self.ctx.may.contains(f) && !self.ctx.noret.contains(f) => Some((self.ctx.func_ty[*f as usize], Some(*f))),
                    Op::CallIndirect { type_index: t, table_index } if self.ctx.may_ty.contains(t) => { ensure!(*table_index == 0); Some((*t, None)) }
                    _ => None };
                match site { Some((ty, direct)) => { self.sites += 1; K::Site { id: self.sites, op, ty, direct } } None => K::Op(op) }
            };
            let nh = self.v.operand_stack_height() as usize;
            let pushes = if stop { vec![] } else { self.top(nh - h) };
            for (i, t) in pushes.iter().enumerate() { stack.push((*t, id, i)); }
            out.push(Node { id, k, h, params, pushes, under, lo: lo + 1, hi: self.sites + 1 });
            if stop {
                // Drop dead code up to the end of this sequence.
                let mut depth = 0;
                loop { let (op, off) = self.ops.next().context("eof")??; 
                    if depth == 0 && matches!(op, Op::End | Op::Else) { self.v.op(off, &op)?; return Ok((out, if let Op::End = op { Term::End } else { Term::Else })) }
                    match op { Op::Block { .. } | Op::Loop { .. } | Op::If { .. } | Op::TryTable { .. } => depth += 1, Op::End => depth -= 1, _ => {} }
                    self.v.op(off, &op)?; }
            }
        }
    }
}

type Slot = (usize, ValType);
fn collect(ns: &[Node], tee: &mut HashMap<(usize, usize), Slot>, slots: &mut Vec<Slot>, saved: &mut usize) {
    for n in ns {
        if n.lo < n.hi { let base = n.h - n.under.len();
            for (i, (t, p, r)) in n.under.iter().enumerate() { let s = (base + i, *t); if tee.insert((*p, *r), s).is_none() { *saved += 1; } if !slots.contains(&s) { slots.push(s); } } }
        if let K::Ctl(c) = &n.k { collect(&c.body, tee, slots, saved); if let Some(e) = &c.els { collect(e, tee, slots, saved); } }
    }
}

type Set = Vec<u64>;
fn or(a: &mut Set, b: &Set) -> bool { let mut ch = false; for (x, y) in a.iter_mut().zip(b) { if *x | y != *x { *x |= y; ch = true } } ch }
/// Backward liveness of original locals. `live_at[site]` is what a frame suspended in that call still needs.
struct Live { calls: HashMap<usize, Set>, labels: Vec<Set>, at: Vec<Set>, empty: Set, handlers: Vec<Set> }
impl Live {
    fn seq(&mut self, ns: &[Node], mut out: Set) -> Set {
        for n in ns.iter().rev() { out = self.node(n, out); }
        out
    }
    fn lab(&self, d: u32) -> Set { self.labels[self.labels.len() - 1 - d as usize].clone() }
    fn node(&mut self, n: &Node, mut out: Set) -> Set {
        match &n.k {
            K::Site { id, .. } => { out = self.throwing(out); or(&mut self.at[*id as usize], &out); out }
            K::Op(o) => { match o {
                Op::LocalGet { local_index: l } => out[*l as usize / 64] |= 1 << (l % 64),
                Op::LocalSet { local_index: l } | Op::LocalTee { local_index: l } => out[*l as usize / 64] &= !(1 << (l % 64)),
                Op::Br { relative_depth } => out = self.lab(*relative_depth),
                Op::BrIf { relative_depth } => { let l = self.lab(*relative_depth); or(&mut out, &l); }
                Op::BrTable { targets } => { out = self.lab(targets.default()); for t in targets.targets() { let l = self.lab(t.unwrap()); or(&mut out, &l); } }
                Op::Return | Op::Unreachable | Op::ReturnCall { .. } | Op::ReturnCallIndirect { .. } => out = self.empty.clone(),
                Op::Throw { .. } | Op::ThrowRef => { let e = self.empty.clone(); out = self.throwing(e) }
                Op::Call { .. } | Op::CallIndirect { .. } => { out = self.throwing(out); let e = self.empty.clone(); or(self.calls.entry(n.id).or_insert(e), &out); }
                _ => {} } out }
            K::Ctl(c) => match c.kind {
                Kind::Block => { self.labels.push(out.clone()); let r = self.seq(&c.body, out); self.labels.pop(); r }
                Kind::If => { self.labels.push(out.clone()); let mut a = self.seq(&c.body, out.clone()); let b = match &c.els { Some(e) => self.seq(e, out), None => out }; self.labels.pop(); or(&mut a, &b); a }
                Kind::Loop => { let mut head = self.empty.clone(); loop { self.labels.push(head.clone()); let r = self.seq(&c.body, out.clone()); self.labels.pop(); if !or(&mut head, &r) { return head } } }
                Kind::Try => {
                    let mut h = self.empty.clone(); for x in &c.catches { let l = match x { wp::Catch::One { label, .. } | wp::Catch::OneRef { label, .. } | wp::Catch::All { label } | wp::Catch::AllRef { label } => *label }; let s = self.lab(l); or(&mut h, &s); }
                    self.handlers.push(h); self.labels.push(out.clone()); let r = self.seq(&c.body, out); self.labels.pop(); self.handlers.pop(); r }
            },
        }
    }
    fn throwing(&self, mut out: Set) -> Set { for h in &self.handlers { or(&mut out, h); } out }
}

struct Em<'a, 'c> {
    ctx: &'c mut Ctx, code: Vec<I<'a>>, labels: Vec<u32>, orig: Vec<u32>, next: u32, cold: bool,
    pc: u32, rw: u32, tee: &'c HashMap<(usize, usize), Slot>, slot: HashMap<Slot, u32>, slot_ty: Vec<ValType>, slot0: u32,
    pad: &'c HashMap<u32, (u32, bool)>, // site -> (pad label, shared pad)
    fn_try: bool, in_try: u32, kill: &'c Vec<Vec<(u32, ValType)>>, ckill: &'c HashMap<usize, Vec<(u32, ValType)>>, zero: HashSet<u32>, dead: bool, meet: Vec<Option<HashSet<u32>>>, // one try around the body; locals each site need not save; locals known to be zero
}
impl<'a> Em<'a, '_> {
    fn e(&mut self, i: I<'a>) { if let I::LocalSet(l) | I::LocalTee(l) = &i { self.zero.remove(l); } self.code.push(i) }
    fn open(&mut self, i: I<'a>) -> u32 { let l = self.next; self.next += 1; self.e(i); self.labels.push(l); l }
    fn close(&mut self) { self.e(I::End); self.labels.pop(); }
    fn rel(&self, l: u32) -> u32 { (self.labels.len() - 1 - self.labels.iter().rposition(|x| *x == l).unwrap()) as u32 }
    fn br(&self, d: u32) -> u32 { self.rel(self.orig[self.orig.len() - 1 - d as usize]) }
    fn bt(&mut self, p: &[ValType], r: &[ValType]) -> we::BlockType {
        if p.is_empty() && r.is_empty() { we::BlockType::Empty } else if p.is_empty() && r.len() == 1 { we::BlockType::Result(vt(r[0])) } else { we::BlockType::FunctionType(self.ctx.ty(p, r)) }
    }
    fn wbt(&self, b: WB) -> we::BlockType { match b { WB::Empty => we::BlockType::Empty, WB::Type(t) => we::BlockType::Result(vt(t)), WB::FuncType(i) => we::BlockType::FunctionType(i) } }
    fn sl(&mut self, h: usize, t: ValType) -> u32 { let n = self.slot0 + self.slot_ty.len() as u32; if let Some(i) = self.slot.get(&(h, t)) { return *i } self.slot.insert((h, t), n); self.slot_ty.push(t); n }
    fn spill(&mut self, h: usize, ts: &[ValType]) { for (i, t) in ts.iter().enumerate().rev() { let l = self.sl(h + i, *t); self.e(I::LocalSet(l)); } }
    fn fill(&mut self, h: usize, ts: &[ValType]) { for (i, t) in ts.iter().enumerate() { let l = self.sl(h + i, *t); self.e(I::LocalGet(l)); } }
    /// Known-zero locals where control joins the end of a label: the intersection over every way in.
    fn join(&mut self, d: u32) { let i = self.meet.len() - 1 - d as usize; if self.dead { return } match &mut self.meet[i] { Some(m) => { let z = &self.zero; m.retain(|l| z.contains(l)); } m => *m = Some(self.zero.clone()) } }
    /// Zero locals the handler does not need, so the engine does not keep them alive for it.
    fn clear(&mut self, ls: &[(u32, ValType)]) {
        for (l, t) in ls { if self.zero.contains(l) { continue }
            self.e(match t { ValType::I32 => I::I32Const(0), ValType::I64 => I::I64Const(0), ValType::F32 => I::F32Const(0f32.into()), ValType::F64 => I::F64Const(0f64.into()), ValType::V128 => I::V128Const(0),
                _ => I::RefNull(we::HeapType::Abstract { shared: false, ty: we::AbstractHeapType::Exn }) });
            self.e(I::LocalSet(*l)); self.zero.insert(*l); }
    }
    /// Save results that lie under a later may-fork call.
    fn save(&mut self, n: &Node) {
        if n.pushes.len() == 1 { if let Some(s) = self.tee.get(&(n.id, 0)) { let l = self.slot[s]; self.e(I::LocalTee(l)); } }
        else if (0..n.pushes.len()).any(|i| self.tee.contains_key(&(n.id, i))) { self.spill(n.h, &n.pushes); self.fill(n.h, &n.pushes); }
    }
    fn seq(&mut self, ns: &[Node<'a>]) -> Result<()> {
        let k = if self.cold { ns.iter().filter(|n| n.lo < n.hi).count() } else { 0 };
        if k == 0 { for n in ns { self.node(n)?; self.save(n); } return Ok(()) }
        // Cold: enter just before whichever item contains the call being resumed.
        for _ in 0..=k { self.open(I::Block(we::BlockType::Empty)); }
        self.e(I::LocalGet(self.rw)); self.e(I::I32Eqz); self.e(I::BrIf(0));
        for (j, n) in ns.iter().filter(|n| n.lo < n.hi).enumerate() {
            if j + 1 == k { self.e(I::Br(k as u32)); } else { self.e(I::LocalGet(self.rw)); self.e(I::I32Const(n.hi as i32)); self.e(I::I32LtU); self.e(I::BrIf(j as u32 + 1)); }
        }
        self.close();
        for n in ns {
            if n.lo == n.hi { self.node(n)?; self.save(n); continue }
            self.spill(n.h, &n.params); for _ in &n.under { self.e(I::Drop); }
            self.close();
            self.node(n)?;
            if !n.under.is_empty() && !matches!(n.pushes.as_slice(), [] if false) {
                self.spill(n.h, &n.pushes);
                let base = n.h - n.under.len(); let u: Vec<ValType> = n.under.iter().map(|u| u.0).collect();
                self.fill(base, &u); self.fill(n.h, &n.pushes);
            }
            self.save(n);
        }
        Ok(())
    }
    fn node(&mut self, n: &Node<'a>) -> Result<()> {
        let sited = n.lo < n.hi;
        match &n.k {
            K::Op(o) => {
                if self.fn_try && !self.cold && self.in_try == 0 && matches!(o, Op::Call { .. } | Op::CallIndirect { .. }) { let k = self.ckill; if let Some(v) = k.get(&n.id) { self.clear(v); } }
                match o {
                    Op::Br { relative_depth: d } => { self.join(*d); self.dead = true } Op::BrIf { relative_depth: d } => self.join(*d),
                    Op::BrTable { targets } => { for t in targets.targets() { self.join(t.unwrap()); } self.join(targets.default()); self.dead = true }
                    Op::Return | Op::Unreachable | Op::Throw { .. } | Op::ThrowRef | Op::ReturnCall { .. } | Op::ReturnCallIndirect { .. } => self.dead = true, _ => {} }
                let i = match o {
                Op::Br { relative_depth: d } => I::Br(self.br(*d)), Op::BrIf { relative_depth: d } => I::BrIf(self.br(*d)),
                Op::BrTable { targets } => { let t: Vec<u32> = targets.targets().map(|t| self.br(t.unwrap())).collect(); I::BrTable(Cow::Owned(t), self.br(targets.default())) }
                Op::BrOnNull { .. } | Op::BrOnNonNull { .. } | Op::BrOnCast { .. } | Op::BrOnCastFail { .. } | Op::Resume { .. } => bail!("unsupported branch {o:?}"),
                o => Re(self.ctx).instruction(o.clone()).map_err(|e| anyhow!("{e:?}"))? };
                self.e(i) }
            K::Site { id, op, ty, direct } => {
                let (pad, shared) = self.pad[id]; let tag = self.ctx.helper.tag;
                if shared { self.e(I::I32Const(*id as i32)); self.e(I::LocalSet(self.pc)); }
                let whole = self.fn_try && self.in_try == 0;
                if self.fn_try && !self.cold { let k = self.kill; self.clear(&k[*id as usize]); }
                let label = self.rel(pad); let catch = vec![we::Catch::OneRef { tag, label }];
                let call = Re(self.ctx).instruction(op.clone()).map_err(|e| anyhow!("{e:?}"))?;
                let results = self.ctx.types[*ty as usize].results().to_vec();
                if whole && !self.cold { self.e(call); } else if !self.cold {
                    let bt = self.bt(&n.params, &results);
                    self.open(I::TryTable(bt, Cow::Owned(catch))); self.e(call); self.close();
                } else {
                    let bt = self.bt(&[], &results);
                    if whole { self.open(I::Block(bt)); } else { self.open(I::TryTable(bt, Cow::Owned(catch))); }
                    self.e(I::LocalGet(self.rw)); self.open(I::If(bt)); self.e(I::I32Const(0)); self.e(I::LocalSet(self.rw));
                    let h = self.ctx.helper;
                    if *direct == Some(self.ctx.fork_import) { self.e(I::Call(h.fork_done)); }
                    else {
                        // The next record must belong to the function called here.
                        if let (Some(f), false) = (direct, self.ctx.has_tail) { let r = self.ctx.resume_idx[f]; self.e(I::GlobalGet(h.rp)); self.e(I::I32Load(marg(0))); self.e(I::I32Const(r as i32)); self.e(I::I32Ne); self.e(I::If(we::BlockType::Empty)); self.e(I::Unreachable); self.e(I::End); self.e(I::Call(self.ctx.cold0 + r)); }
                        else { let d = *self.ctx.dispatch.get(&results).context("no resumable callee of this type")?; self.e(I::Call(d)); }
                    }
                    self.e(I::Else); self.fill(n.h, &n.params); self.e(call); self.close(); self.close();
                }
            }
            K::Ctl(c) => {
                let bt = self.wbt(c.bt);
                if self.cold && sited { match c.kind {
                    Kind::If => { let hi = c.body.iter().map(|n| n.hi).max().unwrap_or(n.lo); 
                        self.e(I::LocalGet(self.rw)); self.e(I::I32Const(hi as i32)); self.e(I::I32LtU); self.fill(n.h, &n.params); self.e(I::LocalGet(self.rw)); self.e(I::Select); }
                    _ => ensure!(n.params.is_empty(), "block parameters are not supported") } }
                let i = match c.kind { Kind::Block => I::Block(bt), Kind::Loop => I::Loop(bt), Kind::If => I::If(bt), Kind::Try => {
                    let cs = c.catches.iter().map(|x| match x { wp::Catch::One { tag, label } => we::Catch::One { tag: *tag, label: self.br(*label) }, wp::Catch::OneRef { tag, label } => we::Catch::OneRef { tag: *tag, label: self.br(*label) },
                        wp::Catch::All { label } => we::Catch::All { label: self.br(*label) }, wp::Catch::AllRef { label } => we::Catch::AllRef { label: self.br(*label) } }).collect(); I::TryTable(bt, Cow::Owned(cs)) } };
                let was = (self.zero.clone(), self.dead); self.meet.push(None);
                if c.kind == Kind::Loop { let mut set = HashSet::new(); assigned(&c.body, self.tee, &self.slot, &mut set); self.zero.retain(|l| !set.contains(l) && (*l != self.pc || n.lo == n.hi)); }
                // An exception can arrive at a handler from any call inside: assume nothing there.
                for x in &c.catches { let (wp::Catch::One { label, .. } | wp::Catch::OneRef { label, .. } | wp::Catch::All { label } | wp::Catch::AllRef { label }) = x; let i = self.meet.len() - 2 - *label as usize; self.meet[i] = Some(HashSet::new()); }
                let l = self.open(i); self.orig.push(l); let t = (c.kind == Kind::Try) as u32; self.in_try += t;
                self.seq(&c.body)?; self.in_try -= t;
                if let Some(e) = &c.els { self.join(0); (self.zero, self.dead) = was.clone(); self.e(I::Else); self.seq(e)?; }
                else if c.kind == Kind::If { self.join(0); (self.zero, self.dead) = was; }
                if c.kind != Kind::Loop { self.join(0); match self.meet.pop().unwrap() { Some(z) => { self.zero = z; self.dead = false } None => self.dead = true } } else { self.meet.pop(); }
                self.orig.pop(); self.close();
            }
        }
        Ok(())
    }
}

fn assigned(ns: &[Node], tee: &HashMap<(usize, usize), Slot>, slot: &HashMap<Slot, u32>, out: &mut HashSet<u32>) {
    for n in ns { for i in 0..n.pushes.len() { if let Some(s) = tee.get(&(n.id, i)) { out.insert(slot[s]); } }
        match &n.k { K::Op(Op::LocalSet { local_index: l } | Op::LocalTee { local_index: l }) => { out.insert(*l); } K::Ctl(c) => { assigned(&c.body, tee, slot, out); if let Some(e) = &c.els { assigned(e, tee, slot, out) } } _ => {} } }
}
fn is_exn(t: ValType) -> bool { matches!(t, ValType::Ref(r) if r == wp::RefType::EXN || r == wp::RefType::EXNREF) }
fn size_of(t: ValType) -> Option<u32> { if is_exn(t) { Some(8) } else { mem(t) } }

/// Slots each site needs: the operands under it at every enclosing level.
fn site_slots(ns: &[Node], cur: &mut Vec<Slot>, out: &mut Vec<Vec<Slot>>) {
    for n in ns { if n.lo == n.hi { continue } let keep = cur.len(); let base = n.h - n.under.len();
        cur.extend(n.under.iter().enumerate().map(|(i, u)| (base + i, u.0)));
        match &n.k { K::Site { id, .. } => out[*id as usize] = cur.clone(), K::Ctl(c) => { site_slots(&c.body, cur, out); if let Some(e) = &c.els { site_slots(e, cur, out) } } _ => {} }
        cur.truncate(keep); }
}

pub fn rewrite<'a>(p: Parsed<'a>, ctx: &mut Ctx, f: u32, opt: &Opts, st: &mut Stats) -> Result<(we::Function, Option<we::Function>)> {
    let np = p.params.len(); let nl = np + p.locals.len();
    let all: Vec<ValType> = p.params.iter().chain(&p.locals).copied().collect();
    let (mut tee, mut slots) = (HashMap::new(), vec![]);
    collect(&p.body, &mut tee, &mut slots, &mut st.saved);
    ensure!(!tee.keys().any(|k| k.0 == usize::MAX));
    let (pc, tmp, rw) = (nl as u32, nl as u32 + 1, nl as u32 + 2);
    let slot0 = nl as u32 + 3;
    let slot: HashMap<Slot, u32> = slots.iter().enumerate().map(|(i, s)| (*s, slot0 + i as u32)).collect();
    // What to save at each site.
    let ns = p.nsites as usize; let empty = vec![0u64; nl / 64 + 1];
    let mut live = Live { calls: HashMap::new(), labels: vec![empty.clone()], at: vec![empty.clone(); ns + 1], empty: empty.clone(), handlers: vec![] };
    live.seq(&p.body, empty.clone());
    let mut need = vec![vec![]; ns + 1]; site_slots(&p.body, &mut vec![], &mut need);
    let mut want: Vec<Vec<u32>> = (0..=ns).map(|s| { let mut w: Vec<u32> = (0..nl as u32).filter(|l| live.at[s][*l as usize / 64] >> (l % 64) & 1 == 1).collect(); w.extend(need[s].iter().map(|x| slot[x])); w.sort(); w.dedup(); w }).collect();
    let mut union: Vec<u32> = want[1..].iter().flatten().copied().collect(); union.sort(); union.dedup();
    let kill: Vec<Vec<(u32, ValType)>> = want.iter().map(|w| union.iter().filter(|l| !w.contains(l)).map(|l| (*l, if (*l as usize) < nl { all[*l as usize] } else { slots[(*l - slot0) as usize].1 })).collect()).collect();
    let ckill: HashMap<usize, Vec<(u32, ValType)>> = if !opt.kill_calls { HashMap::new() } else { live.calls.iter().map(|(n, at)| { let mut v: Vec<(u32, ValType)> = union.iter().filter(|l| (**l as usize) < nl && at[**l as usize / 64] >> (**l % 64) & 1 == 0).map(|l| (*l, all[*l as usize])).collect(); v.push((pc, ValType::I32)); (*n, v) }).collect() };
    if !opt.liveness || opt.fn_try { for w in &mut want[1..] { *w = union.clone(); } }
    let ty_of = |l: u32| -> ValType { if (l as usize) < nl { all[l as usize] } else { slots[(l - slot0) as usize].1 } };
    let mut offs: HashMap<u32, u32> = HashMap::new(); let mut size = 8u32;
    for l in &union { if let Some(s) = size_of(ty_of(*l)) { offs.insert(*l, size); size += s; } }
    let size = (size + 7) & !7;
    // Sites that save the same things share a landing pad.
    let mut groups: Vec<(Vec<u32>, Vec<u32>)> = vec![];
    for s in 1..=ns { match groups.iter_mut().find(|g| g.0 == want[s]) { Some(g) => g.1.push(s as u32), None => groups.push((want[s].clone(), vec![s as u32])) } }
    let pad: HashMap<u32, (u32, bool)> = groups.iter().enumerate().flat_map(|(i, g)| g.1.iter().map(move |s| (*s, (i as u32, g.1.len() > 1)))).collect();
    st.sites += ns; st.pads += groups.len();
    let ridx = ctx.resume_idx[&f];
    let gen = |cold: bool, ctx: &mut Ctx| -> Result<we::Function> {
        let mut e = Em { ctx, code: vec![], labels: vec![u32::MAX], orig: vec![], next: 0, cold, pc, rw, tee: &tee, slot: slot.clone(), slot_ty: slots.iter().map(|s| s.1).collect(), slot0, pad: &pad, fn_try: opt.fn_try, in_try: 0, kill: &kill, ckill: &ckill, zero: if cold { HashSet::new() } else { (np as u32..slot0 + slots.len() as u32).collect() }, dead: false, meet: vec![None] };
        if cold {
            let (rp, _) = (e.ctx.helper.rp, 0);
            e.e(I::GlobalGet(rp)); e.e(I::LocalTee(tmp)); e.e(I::I32Load(marg(4))); e.e(I::LocalSet(rw));
            for l in &union { if let Some(o) = offs.get(l) { e.e(I::LocalGet(tmp)); if is_exn(ty_of(*l)) { e.e(I::I32Const(*o as i32)); e.e(I::I32Add); let u = e.ctx.helper.unpack; e.e(I::Call(u)); } else { e.e(load(ty_of(*l), *o)); } e.e(I::LocalSet(*l)); } }
            e.e(I::LocalGet(tmp)); e.e(I::I32Const(size as i32)); e.e(I::I32Add); e.e(I::GlobalSet(rp));
        }
        for _ in &groups { e.open(I::Block(we::BlockType::Result(we::ValType::EXNREF))); }
        let bt = e.bt(&[], &p.results); let l = if opt.fn_try { let c = vec![we::Catch::OneRef { tag: e.ctx.helper.tag, label: 0 }]; e.open(I::TryTable(bt, Cow::Owned(c))) } else { e.open(I::Block(bt)) }; e.orig.push(l);
        e.seq(&p.body)?;
        e.close(); e.e(I::Return);
        for g in groups.iter().rev() {
            e.close();
            e.e(I::I32Const(size as i32)); e.e(I::I32Const(ridx as i32)); if g.1.len() > 1 { e.e(I::LocalGet(pc)) } else { e.e(I::I32Const(g.1[0] as i32)) }
            let push = e.ctx.helper.push; e.e(I::Call(push)); e.e(I::LocalSet(tmp));
            for l in &g.0 { if let Some(o) = offs.get(l) { if is_exn(ty_of(*l)) { e.ctx.exn = true; e.e(I::LocalGet(*l)); e.e(I::LocalGet(tmp)); e.e(I::I32Const(*o as i32)); e.e(I::I32Add); let k = e.ctx.helper.pack; e.e(I::Call(k)); } else { e.e(I::LocalGet(tmp)); e.e(I::LocalGet(*l)); e.e(store(ty_of(*l), *o)); } } }
            if e.ctx.noret.contains(&f) { e.e(I::Drop); let t = e.ctx.helper.tag + 1; e.e(I::Throw(t)); } else { e.e(I::ThrowRef); }
        }
        let mut locals: Vec<ValType> = if cold { all.clone() } else { p.locals.clone() };
        locals.extend([ValType::I32; 3]); locals.extend(&e.slot_ty);
        let mut runs: Vec<(u32, we::ValType)> = vec![]; for t in locals { let t = vt(t); match runs.last_mut() { Some(r) if r.1 == t => r.0 += 1, _ => runs.push((1, t)) } }
        let mut out = we::Function::new(runs); let mut raw = vec![]; for i in &e.code { i.encode(&mut raw); } raw.push(0x0b); out.raw(raw); Ok(out)
    };
    let hot = gen(false, ctx)?; let cold = if opt.hot_only { None } else { Some(gen(true, ctx)?) };
    Ok((hot, cold))
}
