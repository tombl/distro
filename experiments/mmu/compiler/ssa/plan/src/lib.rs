//! Offset plans for PREVALIDATED Lowland modules. Used to compare two ways
//! to infer the same virtual address at consecutive scalar memory sites.
//! Plans carry no rights, physical addresses or cached data. The checked
//! emitter separately enforces the legal shape of a guard and poll boundaries.
use wasmparser::{Operator, Parser, Payload, WasmFeatures};

#[derive(Default)]
pub struct Results {
    pub sites: usize,
    pub bodies: usize,
    pub lifted: usize,
    pub covered: usize,
    pub pairs: Vec<u32>,
    pub extra: usize,
    pub missed: usize,
}

#[derive(Default)]
struct Block {
    // A value number is an original producing byte offset, never zero.
    // The stack only contains the suffix since the last unsupported op.
    stack: Vec<u32>,
    // (last written window, value number)
    locals: Vec<(u32, u32)>,
    window: u32,
    previous: u32,
}

impl Block {
    fn cut(&mut self, at: u32) {
        self.window = at;
        self.stack.clear();
        self.previous = 0;
    }
    fn pop(&mut self) -> u32 {
        self.stack.pop().unwrap_or(0)
    }
    // Only propagate actual local copies. A computed or loaded value gets
    // a fresh identity even if the expression looks identical.
    fn visit(&mut self, at: u32, byte: u8, op: &Operator<'_>) -> Option<bool> {
        match *op {
            Operator::LocalGet { local_index: i }
            | Operator::LocalSet { local_index: i }
            | Operator::LocalTee { local_index: i } => {
                let i = i as usize;
                // A bounded local namespace. An over-budget site ends a window.
                if i >= 65536 {
                    self.cut(at);
                    return None;
                }
                if i >= self.locals.len() {
                    self.locals.resize(i + 1, (0, 0));
                }
                let id = if byte == 0x20 {
                    let (w, v) = self.locals[i];
                    if self.window == w {
                        v
                    } else {
                        at
                    }
                } else {
                    let v = self.pop();
                    if v == 0 {
                        at
                    } else {
                        v
                    }
                };
                self.locals[i] = (self.window, id);
                if byte != 0x21 {
                    self.stack.push(id);
                }
            }
            _ => match byte {
                0x1a => {
                    self.pop();
                }
                0x41..=0x44 => self.stack.push(at),
                0x45..=0x78 => {
                    self.pop();
                    if !matches!(byte, 0x45 | 0x50 | 0x67..=0x69) {
                        self.pop();
                    }
                    self.stack.push(at);
                }
                0x28..=0x3e => {
                    let store = byte >= 0x36;
                    if store {
                        self.pop();
                    }
                    let base = self.pop();
                    let same = base != 0 && base == self.previous;
                    self.previous = base;
                    if !store {
                        self.stack.push(at);
                    }
                    return Some(same);
                }
                _ => self.cut(at),
            },
        }
        None
    }
}

// For a fair comparison both versions use the same straight-line windows.
// No datum computed by this scanner can authorize eliding a permission check.
pub fn analyze(bytes: &[u8]) -> Result<Results, String> {
    if bytes.len() > u32::MAX as usize {
        return Err("module size".into());
    }
    let mut p = Parser::new(0);
    p.set_features(WasmFeatures::all());
    let mut res = Results::default();
    let mut block = Block::default();
    #[cfg(feature = "ssa")]
    let m =
        waffle::Module::from_wasm_bytes(bytes, &Default::default()).map_err(|e| e.to_string())?;
    #[cfg(feature = "ssa")]
    let mut funcs = m
        .funcs
        .entries()
        .filter_map(|(i, d)| matches!(d, waffle::FuncDecl::Lazy(..)).then_some(i));
    let mut sites = Vec::new();
    for payload in p.parse_all(bytes) {
        let Payload::CodeSectionEntry(body) = payload.map_err(|e| e.to_string())? else {
            continue;
        };
        block.cut(body.range().start as u32);
        res.bodies += 1;
        sites.clear();
        let mut r = body.get_operators_reader().map_err(|e| e.to_string())?;
        #[cfg(feature = "ssa")]
        let mut supported = true;
        while !r.eof() {
            let at = r.original_position();
            let op = r.read().map_err(|e| e.to_string())?;
            let byte = bytes[at];
            #[cfg(feature = "ssa")]
            if matches!(
                byte,
                6..=10 | 0x18 | 0x19 | 0x1f | 0xfe | 0x12 | 0x13 | 0x15
            ) || matches!(op, Operator::MemoryInit { .. } | Operator::DataDrop { .. })
            {
                supported = false
            }
            if let Some(same) = block.visit(at as u32, byte, &op) {
                sites.push((at as u32, block.window, same));
            }
        }
        res.sites += sites.len();
        #[cfg(feature = "ssa")]
        {
            let f = funcs.next().ok_or("function index")?;
            if supported {
                if let Ok(ir) = m.clone_and_expand_body(f) {
                    res.lifted += 1;
                    res.covered += ir.scalar_bases.len();
                    let mut before = None;
                    let mut addr = ir.scalar_bases.iter().peekable();
                    for &(pos, w, cheap) in &sites {
                        let here = if addr.peek().is_some_and(|(pc, _)| *pc == pos) {
                            Some((w, ir.resolve_alias(addr.next().unwrap().1)))
                        } else {
                            None
                        };
                        let same = here.is_some() && here == before;
                        if same != cheap {
                            if same {
                                res.extra += 1;
                            } else {
                                res.missed += 1;
                            }
                        }
                        if same {
                            res.pairs.push(pos);
                        }
                        before = here;
                    }
                    if addr.next().is_some() {
                        return Err("unmatched SSA source positions".into());
                    }
                    continue;
                }
            }
        }
        for &(pos, _, same) in &sites {
            if same {
                res.pairs.push(pos);
            }
        }
    }
    Ok(res)
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    use super::*;
    use std::cell::RefCell;
    thread_local! {
        static INPUT: RefCell<Vec<u8>> = RefCell::default();
        static PLAN: RefCell<Results> = RefCell::default();
    }
    #[no_mangle]
    pub extern "C" fn input(n: usize) -> *mut u8 {
        INPUT.with_borrow_mut(|v| {
            v.resize(n, 0);
            v.as_mut_ptr()
        })
    }
    #[no_mangle]
    pub extern "C" fn scan() -> usize {
        PLAN.with_borrow_mut(|r| {
            *r = Results::default();
            *r = INPUT.with_borrow(|v| analyze(&v)).unwrap();
            r.pairs.len()
        })
    }
    #[no_mangle]
    pub extern "C" fn pairs() -> *const u32 {
        PLAN.with_borrow(|r| r.pairs.as_ptr())
    }
}
