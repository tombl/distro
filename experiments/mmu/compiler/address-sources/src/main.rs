// Attribute dynamically counted scalar accesses to the first nonconstant input
// to the address. Analyze the saved Wasm and counters only. No emitted code.
use std::{collections::BTreeMap, env, fs};
use waffle::{entity::EntityRef, FunctionBody as IR, Operator as I, Value, ValueDef as Def};
use wasmparser::{Operator as Op, Parser, Payload, WasmFeatures};
fn constant(b: &IR, v: Value) -> Option<i32> {
    if let Def::Operator(I::I32Const { value }, _, _) = b.values[b.resolve_alias(v)] {
        Some(value as i32)
    } else {
        None
    }
}
fn fold(b: &IR, v: Value) -> (Value, i32) {
    let mut v = b.resolve_alias(v);
    let mut delta = 0i32;
    for _ in 0..8 {
        if let Def::Operator(op @ (I::I32Add | I::I32Sub), a, _) = b.values[v] {
            let pair = &b.arg_pool[a];
            if let Some(n) = constant(b, pair[1]) {
                delta = delta.wrapping_add(if op == I::I32Add { n } else { n.wrapping_neg() });
                v = b.resolve_alias(pair[0]);
                continue;
            }
        }
        break;
    }
    (v, delta)
}
fn classify(b: &IR, v: Value) -> &'static str {
    let (root, _) = fold(b, v);
    match b.values[root] {
        Def::Operator(I::GlobalGet { global_index }, _, _) if global_index.index() == 0 => "stack",
        Def::Operator(I::GlobalGet { .. }, _, _) => "other_global",
        Def::Operator(I::I32Const { .. }, _, _) => "constant",
        Def::Operator(I::I32Load { .. }, _, _) => "loaded_pointer",
        Def::BlockParam(block, _, _) if block == b.entry => "argument",
        Def::BlockParam(..) => "merge",
        Def::Operator(I::I32Add | I::I32Sub, _, _) => "computed_sum",
        _ => "other",
    }
}
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().collect();
    let data = fs::read(&args[1])?;
    let counters = fs::read(&args[2])?;
    let mut counts = counters
        .chunks_exact(4)
        .map(|x| u32::from_le_bytes(x.try_into().unwrap()) as u64);
    let mut parser = Parser::new(0);
    parser.set_features(WasmFeatures::all());
    let m = waffle::Module::from_wasm_bytes(&data, &Default::default())?;
    let mut funcs = m
        .funcs
        .entries()
        .filter_map(|(f, d)| matches!(d, waffle::FuncDecl::Lazy(..)).then_some(f));
    let mut buckets = BTreeMap::new();
    let mut total = 0;
    let mut minima = BTreeMap::new();
    for p in parser.parse_all(&data) {
        let Payload::CodeSectionEntry(body) = p? else {
            continue;
        };
        let f = funcs.next().unwrap();
        let mut r = body.get_operators_reader()?;
        let mut sites = Vec::new();
        let mut ok = true;
        let mut scope = Vec::new();
        while !r.eof() {
            let pc = r.original_position();
            let op = r.read()?;
            let code = data[pc];
            if matches!(
                code,
                6..=10 | 0x18 | 0x19 | 0x1f | 0xfe | 0x12 | 0x13 | 0x15
            ) || matches!(op, Op::MemoryInit { .. } | Op::DataDrop { .. })
            {
                ok = false;
            }
            if matches!(code, 2..=4 | 6 | 0x1f) {
                scope.push(code);
            }
            if matches!(code, 0x0b | 0x18) {
                scope.pop();
            }
            if code == 3 {
                counts.next().unwrap();
                counts.next().unwrap();
            }
            if (0x28..=0x3e).contains(&code) {
                let c = counts.next().unwrap();
                if c != 0 {
                    sites.push((pc as u32, c, code >= 0x36, scope.contains(&3)));
                }
            }
        }
        if sites.is_empty() {
            continue;
        }
        let ir = if ok {
            m.clone_and_expand_body(f).ok()
        } else {
            None
        };
        let mut bases = BTreeMap::new();
        if let Some(b) = ir.as_ref() {
            for &(pc, v, _) in &b.scalar_bases {
                let key = classify(b, v);
                let index = if key == "stack" {
                    0
                } else {
                    fold(b, v).0.index()
                };
                bases.insert(pc, (key, index));
            }
        }
        // Each non-loop site can run at most once in a single activation.
        // A hypothetical translation per argument or per entire stack frame
        // must occur at least as often as its busiest such site, even if
        // every other site for that group shares it across all branches/calls.
        let mut per_frame = BTreeMap::new();
        for (pc, n, wr, in_loop) in sites {
            let (bucket, idx) = bases.get(&pc).copied().unwrap_or(("unknown", 0));
            if !in_loop && matches!(bucket, "stack" | "argument") {
                let max = per_frame.entry((bucket, idx)).or_insert(0u64);
                *max = (*max).max(n);
            }
            let tally = buckets.entry(bucket).or_insert([0u64; 3]);
            tally[0] += 1;
            tally[1] += n;
            tally[2] += if wr { n } else { 0 };
            total += n;
        }
        for ((key, _), n) in per_frame {
            *minima.entry(key).or_insert(0u64) += n;
        }
    }
    assert!(counts.next().is_none());
    println!("basis\tsites\taccesses\tstores\tpercent");
    for (key, [sites, n, stores]) in buckets {
        println!(
            "{key}\t{sites}\t{n}\t{stores}\t{:.4}",
            100. * n as f64 / total as f64
        );
    }
    eprintln!("total {total}");
    for (key, min) in minima {
        eprintln!("{key} minimum per-activation checks {min}");
    }
    Ok(())
}
