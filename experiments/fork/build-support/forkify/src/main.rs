//! forkify: post-link pass that gives a wasm executable a real fork().
//! See ../JUDGEMENT.md for the design. Usage: forkify IN OUT [--hot-only] [--stats FILE]
use anyhow::{anyhow, bail, ensure, Context, Result};
use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use wasm_encoder::reencode::Reencode;
use wasm_encoder::{self as we, Encode, Instruction as I};
use wasmparser::{self as wp, BlockType as WB, Operator as Op, ValType};

mod func;
use func::*;

pub struct Ctx {
    pub types: Vec<wp::FuncType>,
    pub func_ty: Vec<u32>,          // type of every original function
    pub may: HashSet<u32>,          // functions that may be on the stack at a fork
    pub may_ty: HashSet<u32>,       // types through which a may function can be called indirectly
    pub resume_idx: HashMap<u32, u32>, // original function -> slot in the resume table
    pub fork_import: u32,
    pub nimports: u32,
    pub has_tail: bool, pub exn: bool,
    pub dispatch: HashMap<Vec<ValType>, u32>, pub cold0: u32, // resume the next record, by result type; index of the first resume copy
    pub noret: HashSet<u32>,        // functions that neither return nor throw: nothing above them needs saving
    // indices in the output module
    pub helper: Helpers,
}
#[derive(Default, Clone, Copy)]
pub struct Helpers {
    pub do_fork: u32, pub fork_done: u32, pub push: u32, pub pack: u32, pub unpack: u32, pub tag: u32,
    pub fsp: u32, pub rp: u32,
}
impl Ctx {
    pub fn map(&self, f: u32) -> u32 {
        if f == self.fork_import { self.helper.do_fork } else if f > self.fork_import { f - 1 } else { f }
    }
    pub fn ty(&mut self, p: &[ValType], r: &[ValType]) -> u32 {
        if let Some(i) = self.types.iter().position(|t| t.params() == p && t.results() == r) { return i as u32; }
        self.types.push(wp::FuncType::new(p.to_vec(), r.to_vec()));
        self.types.len() as u32 - 1
    }
}
pub struct Re<'a>(pub &'a Ctx);
impl Reencode for Re<'_> {
    type Error = std::convert::Infallible;
    fn function_index(&mut self, f: u32) -> Result<u32, we::reencode::Error<Self::Error>> { Ok(self.0.map(f)) }
}
pub fn vt(t: ValType) -> we::ValType {
    match t {
        ValType::I32 => we::ValType::I32, ValType::I64 => we::ValType::I64, ValType::F32 => we::ValType::F32,
        ValType::F64 => we::ValType::F64, ValType::V128 => we::ValType::V128,
        ValType::Ref(r) if r == wp::RefType::EXN || r == wp::RefType::EXNREF => we::ValType::EXNREF,
        ValType::Ref(r) if r.is_func_ref() => we::ValType::FUNCREF,
        ValType::Ref(r) if r.is_extern_ref() => we::ValType::EXTERNREF,
        t => panic!("unsupported type {t}"),
    }
}
/// (byte size, load, store) of a storable type; None for references.
pub fn mem(t: ValType) -> Option<u32> {
    match t { ValType::I32 | ValType::F32 => Some(4), ValType::I64 | ValType::F64 => Some(8), ValType::V128 => Some(16), _ => None }
}
pub fn marg(offset: u32) -> we::MemArg { we::MemArg { offset: offset as u64, align: 2, memory_index: 0 } }
pub fn load(t: ValType, o: u32) -> I<'static> {
    let m = marg(o);
    match t { ValType::I32 => I::I32Load(m), ValType::I64 => I::I64Load(m), ValType::F32 => I::F32Load(m), ValType::F64 => I::F64Load(m), _ => I::V128Load(m) }
}
pub fn store(t: ValType, o: u32) -> I<'static> {
    let m = marg(o);
    match t { ValType::I32 => I::I32Store(m), ValType::I64 => I::I64Store(m), ValType::F32 => I::F32Store(m), ValType::F64 => I::F64Store(m), _ => I::V128Store(m) }
}

fn small(params: &[we::ValType], locals: &[(u32, we::ValType)], code: Vec<I>) -> we::Function {
    let _ = params;
    let mut f = we::Function::new(locals.to_vec());
    for i in code { f.instruction(&i); }
    f.instruction(&I::End);
    f
}

fn main() -> Result<()> {
    let a: Vec<String> = std::env::args().collect();
    ensure!(a.len() >= 3, "usage: forkify IN OUT [--hot-only] [--no-liveness] [--only-direct]");
    let flag = |s: &str| a.iter().any(|x| x == s);
    let opt = Opts { hot_only: flag("--hot-only"), liveness: !flag("--no-liveness"), fn_try: !flag("--per-site"), kill_calls: !flag("--no-kill-calls") };
    let bytes = std::fs::read(&a[1])?;
    match run(&bytes, opt, flag("--only-direct"), flag("--list"), flag("--stub"), flag("--no-cut"))? {
        Some(out) => {
            let mut v = wp::Validator::new_with_features(wp::WasmFeatures::all());
            if let Err(e) = v.validate_all(&out) { std::fs::write(&a[2], &out)?; bail!("output does not validate: {e}"); }
            std::fs::write(&a[2], out)?;
        }
        None => { std::fs::write(&a[2], bytes)?; eprintln!("forkify: no fork import, copied unchanged"); }
    }
    Ok(())
}

fn run(bytes: &[u8], opt: Opts, only_direct: bool, list: bool, stub: bool, no_cut: bool) -> Result<Option<Vec<u8>>> {
    let mut v = wp::Validator::new_with_features(wp::WasmFeatures::all());
    let mut types = vec![]; let mut func_ty = vec![]; let mut nimports = 0;
    let mut fork_import = None; let mut syscall = None;
    let mut imports: Vec<wp::Import> = vec![];
    let mut tables = vec![]; let mut mems = vec![]; let mut tags = vec![]; let mut globals: Vec<wp::Global> = vec![];
    let mut exports: Vec<wp::Export> = vec![]; let mut start = None; let mut elems = vec![]; let mut data = None; let mut data_count = None;
    let mut bodies = vec![]; let mut names: BTreeMap<u32, &str> = BTreeMap::new(); let mut gnames: HashMap<u32, &str> = HashMap::new();
    let mut customs: Vec<(&str, &[u8])> = vec![];
    for p in wp::Parser::new(0).parse_all(bytes) {
        let p = p?;
        if let wp::ValidPayload::Func(fv, b) = v.payload(&p)? { bodies.push((fv, b)); }
        match p {
            wp::Payload::TypeSection(r) => for g in r.into_iter_err_on_gc_types() { types.push(g?); },
            wp::Payload::ImportSection(r) => for i in r.into_imports() {
                let i = i?;
                if let wp::TypeRef::Func(t) = i.ty {
                    if i.module == "lowland" && i.name == "fork" { fork_import = Some(nimports); }
                    if i.module == "linux" && i.name == "syscall" { syscall = Some(nimports); }
                    func_ty.push(t); nimports += 1;
                }
                imports.push(i);
            },
            wp::Payload::FunctionSection(r) => for t in r { func_ty.push(t?); },
            wp::Payload::TableSection(r) => for t in r { tables.push(t?.ty); },
            wp::Payload::MemorySection(r) => for t in r { mems.push(t?); },
            wp::Payload::TagSection(r) => for t in r { tags.push(t?); },
            wp::Payload::GlobalSection(r) => for t in r { globals.push(t?); },
            wp::Payload::ExportSection(r) => for t in r { exports.push(t?); },
            wp::Payload::StartSection { func, .. } => start = Some(func),
            wp::Payload::ElementSection(r) => for t in r { elems.push(t?); },
            wp::Payload::DataCountSection { count, .. } => data_count = Some(count),
            wp::Payload::DataSection(r) => data = Some(r),
            wp::Payload::CustomSection(c) => {
                if let wp::KnownCustom::Name(n) = c.as_known() {
                    for s in n { match s { 
                        Ok(wp::Name::Function(m)) => for x in m { let x = x?; names.insert(x.index, x.name); },
                        Ok(wp::Name::Global(m)) => for x in m { let x = x?; gnames.insert(x.index, x.name); }, _ => {} } }
                } else if !c.name().starts_with(".debug") && !c.name().starts_with("reloc") { customs.push((c.name(), c.data())); }
            }
            _ => {}
        }
    }
    let Some(fork_import) = fork_import else { return Ok(None) };
    let syscall = syscall.context("no linux.syscall import")?;
    ensure!(imports.iter().all(|i| !matches!(i.ty, wp::TypeRef::Table(_) | wp::TypeRef::Global(_) | wp::TypeRef::Tag(_))), "unsupported import kind");
    ensure!(tables.len() == 1, "expected one table");
    ensure!(gnames.is_empty() || gnames.get(&0) == Some(&"__stack_pointer"), "global 0 is not the stack pointer");
    let start_fn = exports.iter().find(|e| e.name == "_start").context("no _start")?.index;

    // Which functions can be on the stack at a fork?
    let mut taken: HashSet<u32> = HashSet::new();
    for e in &elems { match e.items.clone() {
        wp::ElementItems::Functions(r) => for f in r { taken.insert(f?); },
        wp::ElementItems::Expressions(_, r) => for x in r { for o in x?.get_operators_reader() { if let Op::RefFunc { function_index } = o? { taken.insert(function_index); } } },
    } }
    let ntotal = func_ty.len() as u32;
    let mut calls: Vec<HashSet<u32>> = vec![]; let mut icalls: Vec<HashSet<u32>> = vec![]; let mut has_tail = false;
    let canon = |t: u32| -> u32 { types.iter().position(|x| *x == types[t as usize]).unwrap() as u32 };
    let mut ncalls = 0;
    for (_, b) in &bodies {
        let (mut c, mut ic) = (HashSet::new(), HashSet::new());
        for o in b.get_operators_reader()? { match o? {
            Op::Call { function_index } => { c.insert(function_index); ncalls += 1; }
            Op::CallIndirect { type_index, .. } => { ic.insert(canon(type_index)); ncalls += 1; }
            Op::ReturnCall { function_index } => { c.insert(function_index); has_tail = true; }
            Op::ReturnCallIndirect { type_index, .. } => { ic.insert(canon(type_index)); has_tail = true; }
            Op::RefFunc { function_index } => { taken.insert(function_index); }
            Op::CallRef { .. } | Op::ReturnCallRef { .. } => bail!("call_ref"),
            _ => {}
        } }
        calls.push(c); icalls.push(ic);
    }
    // A function that can neither return nor throw never needs its callers again.
    let throws = bodies.iter().map(|(_, b)| b.get_operators_reader()).any(|r| r.unwrap().into_iter().any(|o| matches!(o, Ok(Op::Throw { .. } | Op::ThrowRef | Op::TryTable { .. } | Op::Try { .. }))));
    let mut noret: HashSet<u32> = HashSet::new();
    if !throws && !no_cut { loop { let n = noret.len(); for (i, (_, b)) in bodies.iter().enumerate() { let f = nimports + i as u32; if !noret.contains(&f) && types[func_ty[f as usize] as usize].results().is_empty() && !returns(b, &noret)? { noret.insert(f); } } if noret.len() == n { break } } }
    let mut may: HashSet<u32> = [fork_import].into(); let mut may_ty: HashSet<u32> = HashSet::new();
    loop {
        if stub { break }
        let before = may.len();
        if !only_direct { may_ty = may.iter().filter(|f| taken.contains(f) && !noret.contains(f)).map(|f| canon(func_ty[*f as usize])).collect(); }
        for f in nimports..ntotal { let i = (f - nimports) as usize;
            if calls[i].iter().any(|c| may.contains(c) && !noret.contains(c)) || icalls[i].iter().any(|t| may_ty.contains(t)) { may.insert(f); } }
        if may.len() == before { break }
    }
    ensure!(stub || may.contains(&start_fn), "_start never reaches fork");
    may_ty = (0..types.len() as u32).filter(|t| may_ty.contains(&canon(*t))).collect();

    let nout = ntotal - 1; // the import goes away
    let mut order: Vec<u32> = may.iter().copied().filter(|f| *f != fork_import).collect(); order.sort();
    let ntags = tags.len() as u32; let ng = globals.len() as u32;
    let (g_rooted, g_fsp, g_rp, g_ret, g_hdr, g_nr, g_flags) = (ng, ng + 1, ng + 2, ng + 3, ng + 4, ng + 5, ng + 6);
    let ncold = if opt.hot_only { 0 } else { order.len() as u32 };
    let h0 = nout + ncold; // helpers follow the cold copies
    let helper = Helpers { do_fork: h0, fork_done: h0 + 1, push: h0 + 5, pack: h0 + 6, unpack: h0 + 7, tag: ntags, fsp: g_fsp, rp: g_rp };
    let (f_run, f_child, f_root) = (h0 + 2, h0 + 3, h0 + 4);
    let mut classes: BTreeMap<String, (Vec<ValType>, Vec<Option<u32>>)> = BTreeMap::new();
    if ncold > 0 { classes.insert("[]".into(), (vec![], vec![None; order.len()])); }
    for (i, f) in order.iter().enumerate().take(ncold as usize) { let res = types[func_ty[*f as usize] as usize].results().to_vec();
        classes.entry(format!("{res:?}")).or_insert_with(|| (res, vec![None; order.len()])).1[i] = Some(nout + i as u32); }
    let nchunk = (ncold + 255) / 256; let mut dispatch = HashMap::new(); let mut dfns: Vec<(Vec<ValType>, we::Function)> = vec![];
    for (res, tab) in classes.values() { let base = h0 + 8 + dfns.len() as u32; dispatch.insert(res.clone(), base);
        let sel = |shift: bool| vec![I::GlobalGet(g_rp), I::I32Load(marg(0)), I::I32Const(if shift { 8 } else { 255 }), if shift { I::I32ShrU } else { I::I32And }];
        let table = |t: &[Option<u32>], shift: bool| { let live: Vec<u32> = t.iter().flatten().copied().collect(); let n = live.len() as u32; let mut c = vec![I::Block(we::BlockType::Empty); n as usize + 1]; c.extend(sel(shift));
            let mut k = 0; let lab = t.iter().map(|x| if x.is_some() { k += 1; k - 1 } else { n }).collect::<Vec<u32>>(); c.push(I::BrTable(Cow::Owned(lab), n)); for x in live { c.extend([I::End, I::Call(x), I::Return]); } c.extend([I::End, I::Unreachable]); small(&[], &[], c) };
        dfns.push((res.clone(), table(&(0..nchunk).map(|c| Some(base + 1 + c)).collect::<Vec<_>>(), true)));
        for c in tab.chunks(256) { dfns.push((res.clone(), table(c, false))); } }
    let mut ctx = Ctx { dispatch, cold0: nout, types, func_ty, may, may_ty, resume_idx: order.iter().enumerate().map(|(i, f)| (*f, i as u32)).collect(), fork_import, nimports, has_tail, exn: false, noret, helper };

    let mut hot: HashMap<u32, we::Function> = HashMap::new(); let mut cold = vec![]; let mut st = Stats::default();
    let mut code_before = 0usize; let mut code_may = 0usize;
    let mut allocs = wp::FuncValidatorAllocations::default();
    for (i, (fv, b)) in bodies.iter_mut().enumerate() {
        let f = nimports + i as u32; let len = b.range().len(); code_before += len;
        if !ctx.may.contains(&f) { continue }
        code_may += len;
        let fv = std::mem::replace(fv, unsafe_dummy(bytes)?);
        let mut val = fv.into_validator(allocs);
        let p = parse(&mut val, b, &ctx, f).with_context(|| format!("function {f} {:?}", names.get(&f)))?;
        allocs = val.into_allocations();
        let (h, c) = rewrite(p, &mut ctx, f, &opt, &mut st).with_context(|| format!("function {f} {:?}", names.get(&f)))?;
        if list { eprintln!("{f}\t{}\t{len}\t{}\t{}", names.get(&f).unwrap_or(&""), h.byte_len(), c.as_ref().map_or(0, |c| c.byte_len())); }
        hot.insert(f, h); if let Some(c) = c { cold.push((f, c)); }
    }

    // Helpers.
    let mutable: Vec<(u32, ValType)> = globals.iter().enumerate().filter(|(_, g)| g.ty.mutable).map(|(i, g)| (i as u32, g.ty.content_type)).collect();
    let mut off = 0; let mut fields = vec![]; for (g, t) in &mutable { fields.push((*g, *t, off)); off += mem(*t).context("reference global")?; }
    let hsize = (off + 15) & !15;
    let restore = |ptr: I<'static>| -> Vec<I<'static>> { fields.iter().flat_map(|(g, t, o)| [ptr.clone(), load(*t, *o), I::GlobalSet(*g)]).collect() };
    let (i32t, none): (&[ValType], &[ValType]) = (&[ValType::I32], &[]);
    let t_v = ctx.ty(none, none); let t_i_i = ctx.ty(i32t, i32t); let t_i_v = ctx.ty(i32t, none); let t_v_i = ctx.ty(none, i32t); let t_ii_i = ctx.ty(&[ValType::I32; 2], i32t); let t_iii_i = ctx.ty(&[ValType::I32; 3], i32t);
    let child_slot = tables[0].initial as i32;
    let do_fork = small(&[], &[], vec![
        I::GlobalGet(g_rooted), I::I32Eqz, I::If(we::BlockType::Empty), I::I32Const(-38), I::Return, I::End,
        I::LocalGet(0), I::GlobalSet(g_nr), I::LocalGet(1), I::GlobalSet(g_flags),
        I::GlobalGet(0), I::I32Const(-16), I::I32And, I::GlobalSet(g_fsp), I::Throw(ntags)]);
    let mut fd = restore(I::GlobalGet(g_hdr)); fd.push(I::GlobalGet(g_ret));
    let fork_done = small(&[], &[], fd);
    let mut code = vec![I::Loop(we::BlockType::Empty), I::LocalGet(0), I::If(we::BlockType::Empty),
        I::GlobalGet(g_fsp), I::GlobalSet(g_rp), I::GlobalGet(g_fsp), I::I32Const(hsize as i32), I::I32Sub, I::GlobalSet(g_hdr)];
    for (g, t, o) in &fields { code.extend([I::GlobalGet(g_hdr), I::GlobalGet(*g), store(*t, *o)]); }
    code.extend([I::GlobalGet(g_hdr), I::GlobalSet(0), I::GlobalGet(g_nr), I::I32Const(child_slot), I::GlobalGet(g_hdr), I::GlobalGet(g_flags),
        I::I32Const(0), I::I32Const(0), I::I32Const(0), I::Call(ctx.map(syscall)), I::GlobalSet(g_ret), I::End,
        I::I32Const(1), I::LocalSet(0), I::Block(we::BlockType::Empty),
        I::TryTable(we::BlockType::Empty, Cow::Owned(vec![we::Catch::One { tag: ntags, label: 0 }, we::Catch::One { tag: ntags + 1, label: 0 }])),
        ctx.dispatch.get(&vec![]).map_or(I::Unreachable, |f| I::Call(*f)), I::End, I::Return, I::End, I::Br(0), I::End]);
    let run_f = small(&[], &[], if opt.hot_only { vec![I::Unreachable] } else { code });
    let mut code = vec![I::LocalGet(0), I::GlobalSet(g_hdr)]; code.extend(restore(I::LocalGet(0)));
    code.extend([I::LocalGet(0), I::I32Const(hsize as i32), I::I32Add, I::GlobalSet(g_rp), I::I32Const(1), I::GlobalSet(g_rooted), I::I32Const(0), I::Call(f_run), I::Unreachable]);
    let child = small(&[], &[], code);
    let root = small(&[], &[], vec![I::I32Const(!stub as i32), I::GlobalSet(g_rooted), I::Block(we::BlockType::Empty),
        I::TryTable(we::BlockType::Empty, Cow::Owned(vec![we::Catch::One { tag: ntags, label: 0 }, we::Catch::One { tag: ntags + 1, label: 0 }])), I::Call(ctx.map(start_fn)), I::End, I::Return, I::End,
        I::I32Const(1), I::Call(f_run)]);

    let push = small(&[], &[], vec![I::GlobalGet(g_fsp), I::LocalGet(0), I::I32Sub, I::GlobalSet(g_fsp), I::GlobalGet(g_fsp), I::LocalGet(1), I::I32Store(marg(0)),
        I::GlobalGet(g_fsp), I::LocalGet(2), I::I32Store(marg(4)), I::GlobalGet(g_fsp)]);

    // An exnref cannot be stored, so record the tag and payload and throw it again to rebuild it.
    let exn_t = ValType::Ref(wp::RefType::EXNREF); let t_ei_v = ctx.ty(&[exn_t, ValType::I32], none); let t_i_e = ctx.ty(i32t, &[exn_t]); let t_v_ie = ctx.ty(none, &[ValType::I32, exn_t]);
    let known: Vec<u32> = tags.iter().enumerate().filter(|(_, t)| ctx.types[t.func_type_idx as usize].params() == i32t).map(|(i, _)| i as u32).collect();
    let mut code = vec![I::LocalGet(1), I::I32Const(0), I::I32Store(marg(0)), I::LocalGet(0), I::RefIsNull, I::If(we::BlockType::Empty), I::Return, I::End];
    for t in &known { code.extend([I::Block(we::BlockType::Empty), I::Block(we::BlockType::Result(we::ValType::I32)),
        I::TryTable(we::BlockType::Empty, Cow::Owned(vec![we::Catch::One { tag: *t, label: 0 }, we::Catch::All { label: 1 }])), I::LocalGet(0), I::ThrowRef, I::End, I::Unreachable, I::End,
        I::LocalSet(2), I::LocalGet(1), I::I32Const(*t as i32 + 1), I::I32Store(marg(0)), I::LocalGet(1), I::LocalGet(2), I::I32Store(marg(4)), I::Return, I::End]); }
    code.push(I::Unreachable); let pack = small(&[], &[(1, we::ValType::I32)], code);
    let mut code = vec![I::LocalGet(0), I::I32Load(marg(0)), I::I32Eqz, I::If(we::BlockType::Empty), I::RefNull(we::HeapType::Abstract { shared: false, ty: we::AbstractHeapType::Exn }), I::Return, I::End];
    for t in &known { code.extend([I::LocalGet(0), I::I32Load(marg(0)), I::I32Const(*t as i32 + 1), I::I32Eq, I::If(we::BlockType::Empty), I::Block(we::BlockType::FunctionType(t_v_ie)),
        I::TryTable(we::BlockType::Empty, Cow::Owned(vec![we::Catch::OneRef { tag: *t, label: 0 }])), I::LocalGet(0), I::I32Load(marg(4)), I::Throw(*t), I::End, I::Unreachable, I::End,
        I::LocalSet(1), I::Drop, I::LocalGet(1), I::Return, I::End]); }
    // Slots that were dead at the fork hold garbage.
    code.push(I::RefNull(we::HeapType::Abstract { shared: false, ty: we::AbstractHeapType::Exn })); let unpack = small(&[], &[(1, we::ValType::EXNREF)], code);

    // Assemble.
    let dtypes: Vec<u32> = dfns.iter().map(|(r, _)| ctx.ty(&[], r)).collect();
    let cold_types: Vec<u32> = cold.iter().map(|(f, _)| { let r = ctx.types[ctx.func_ty[*f as usize] as usize].results().to_vec(); ctx.ty(&[], &r) }).collect();
    let r = &mut Re(&ctx); let mut m = we::Module::new();
    let mut s = we::TypeSection::new(); for t in &ctx.types { s.ty().function(t.params().iter().map(|t| vt(*t)), t.results().iter().map(|t| vt(*t))); } m.section(&s);
    let mut s = we::ImportSection::new(); let mut k = 0;
    for i in &imports { let is_f = matches!(i.ty, wp::TypeRef::Func(_)); if !(is_f && k == fork_import) { s.import(i.module, i.name, r.entity_type(i.ty)?); } if is_f { k += 1 } } m.section(&s);
    let mut s = we::FunctionSection::new(); for t in &ctx.func_ty[nimports as usize..] { s.function(*t); } for t in &cold_types { s.function(*t); }
    for t in [t_ii_i, t_v_i, t_i_v, t_i_i, t_v, t_iii_i, t_ei_v, t_i_e] { s.function(t); } for t in &dtypes { s.function(*t); } m.section(&s);
    let mut s = we::TableSection::new(); let mut t0 = r.table_type(tables[0])?; t0.minimum += 1; t0.maximum = t0.maximum.map(|m| m.max(t0.minimum)); s.table(t0);
    m.section(&s);
    if !mems.is_empty() { let mut s = we::MemorySection::new(); for t in &mems { s.memory(r.memory_type(*t)?); } m.section(&s); }
    let mut s = we::TagSection::new(); for t in &tags { s.tag(r.tag_type(*t)?); } for _ in 0..2 { s.tag(we::TagType { kind: we::TagKind::Exception, func_type_idx: t_v }); } m.section(&s);
    let mut s = we::GlobalSection::new(); for g in &globals { r.parse_global(&mut s, g.clone())?; }
    for _ in 0..7 { s.global(we::GlobalType { val_type: we::ValType::I32, mutable: true, shared: false }, &we::ConstExpr::i32_const(0)); } m.section(&s);
    let mut s = we::ExportSection::new(); for e in &exports { if e.name == "_start" { s.export("_start", we::ExportKind::Func, f_root); } else { r.parse_export(&mut s, *e)?; } } m.section(&s);
    if let Some(f) = start { m.section(&we::StartSection { function_index: ctx.map(f) }); }
    let mut s = we::ElementSection::new(); for e in &elems { r.parse_element(&mut s, e.clone())?; }
    s.active(None, &we::ConstExpr::i32_const(child_slot), we::Elements::Functions(Cow::Owned(vec![f_child])));
    m.section(&s);
    if let Some(c) = data_count { m.section(&we::DataCountSection { count: c }); }
    let mut s = we::CodeSection::new(); let mut hot_bytes = 0;
    for (i, (_, b)) in bodies.iter().enumerate() { let f = nimports + i as u32;
        if let Some(h) = hot.get(&f) { hot_bytes += h.byte_len(); s.function(h); } else { r.parse_function_body(&mut s, b.clone())?; } }
    let cold_bytes: usize = cold.iter().map(|c| c.1.byte_len()).sum();
    for (_, c) in &cold { s.function(c); }
    for f in [&do_fork, &fork_done, &run_f, &child, &root, &push, &pack, &unpack] { s.function(f); } for (_, f) in &dfns { s.function(f); } m.section(&s);
    if let Some(d) = data { let mut s = we::DataSection::new(); r.parse_data_section(&mut s, d)?; m.section(&s); }
    let mut ns = we::NameSection::new(); let mut nm: BTreeMap<u32, String> = names.iter().filter(|(f, _)| **f != fork_import).map(|(f, n)| (ctx.map(*f), n.to_string())).collect();
    for (i, (f, _)) in cold.iter().enumerate() { nm.insert(nout + i as u32, format!("resume.{}", names.get(f).unwrap_or(&"?"))); }
    for (i, n) in ["do_fork", "fork_done", "run", "child", "root", "push", "pack", "unpack"].iter().enumerate() { nm.insert(h0 + i as u32, format!("fork.{n}")); }
    for i in 0..dfns.len() as u32 { nm.insert(h0 + 8 + i, "fork.dispatch".into()); }
    if !names.is_empty() { let mut map = we::NameMap::new(); for (i, n) in &nm { map.append(*i, n); } ns.functions(&map); m.section(&ns); }
    for (n, d) in customs { m.section(&we::CustomSection { name: Cow::Borrowed(n), data: Cow::Borrowed(d) }); }
    let code_after = code_before - code_may + hot_bytes;
    eprintln!("forkify: {} never return; {}/{} functions, {}/{} call sites; code {} -> hot {} ({:+.1}%) + cold {}; {} landing pads, {} saved operands",
        ctx.noret.len(), order.len(), bodies.len(), st.sites, ncalls, code_before, code_after, 100.0 * (code_after as f64 / code_before as f64 - 1.0), cold_bytes, st.pads, st.saved);
    Ok(Some(m.finish()))
}
/// Can control reach the end of this function, given functions known never to return?
fn returns(b: &wp::FunctionBody, noret: &HashSet<u32>) -> Result<bool> {
    struct C { is_loop: bool, end: bool, live: bool, is_if: bool }
    let mut st = vec![C { is_loop: false, end: false, live: true, is_if: false }]; let mut live = true;
    fn hit(st: &mut [C], d: u32) { let i = st.len() - 1 - d as usize; if !st[i].is_loop { st[i].end = true } }
    for o in b.get_operators_reader()? { let o = o?; match &o {
        Op::Block { .. } | Op::TryTable { .. } => st.push(C { is_loop: false, end: false, live, is_if: false }),
        Op::Loop { .. } => st.push(C { is_loop: true, end: false, live, is_if: false }),
        Op::If { .. } => st.push(C { is_loop: false, end: false, live, is_if: true }),
        Op::Else => { let c = st.last_mut().unwrap(); c.end |= live; c.is_if = false; live = c.live; }
        Op::End => { let c = st.pop().unwrap(); live |= c.end || (c.is_if && c.live); if st.is_empty() { return Ok(live) } }
        _ if !live => {}
        Op::Br { relative_depth: d } => { hit(&mut st, *d); live = false }
        Op::BrIf { relative_depth: d } => hit(&mut st, *d),
        Op::BrTable { targets } => { for t in targets.targets() { hit(&mut st, t?); } hit(&mut st, targets.default()); live = false }
        Op::Return => return Ok(true), Op::ReturnCall { .. } | Op::ReturnCallIndirect { .. } => return Ok(true),
        Op::Unreachable | Op::Throw { .. } | Op::ThrowRef => live = false,
        Op::Call { function_index } if noret.contains(function_index) => live = false,
        Op::BrOnNull { .. } | Op::BrOnNonNull { .. } | Op::BrOnCast { .. } | Op::BrOnCastFail { .. } => return Ok(true),
        _ => {}
    } }
    Ok(true)
}
/// `FuncToValidate` is consumed by validation; re-derive a throwaway to leave in the vector.
fn unsafe_dummy(bytes: &[u8]) -> Result<wp::FuncToValidate<wp::ValidatorResources>> {
    thread_local!(static D: std::cell::RefCell<Option<wp::ValidatorResources>> = const { std::cell::RefCell::new(None) });
    let res = D.with(|d| -> Result<_> { if d.borrow().is_none() {
        let mut v = wp::Validator::new_with_features(wp::WasmFeatures::all());
        for p in wp::Parser::new(0).parse_all(bytes) { if let wp::ValidPayload::Func(f, _) = v.payload(&p?)? { *d.borrow_mut() = Some(f.resources); break } } }
        d.borrow().clone().ok_or(anyhow!("no functions")) })?;
    Ok(wp::FuncToValidate { resources: res, index: 0, ty: 0, features: wp::WasmFeatures::all() })
}
#[allow(dead_code)] fn _unused(_: WB) {}
