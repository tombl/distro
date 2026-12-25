use std::{collections::BTreeMap, env, fs};
use waffle::{wasm_encoder as enc, FuncDecl, Module};
use wasmparser::{Parser, Payload, WasmFeatures};
type R<T> = Result<T, Box<dyn std::error::Error>>;
fn main() -> R<()> {
    let mut args = env::args().skip(1);
    let raw = fs::read(args.next().unwrap())?;
    let name = args.next().unwrap();
    let opts = args.next().unwrap_or_default();
    if let Err(e) = Module::from_wasm_bytes(&raw, &Default::default()) {
        println!("stock reader: {e}")
    }
    // Give the SSA reader the same module shape with an unshared placeholder for env.memory.
    // The original header (including all features and tags) goes straight to output.
    let mut view = raw.clone();
    let key = b"\x03env\x06memory\x02\x03";
    let p = raw.windows(key.len()).position(|w| w == key).unwrap();
    view[p + key.len() - 1] = 1;
    let m = Module::from_wasm_bytes(&view, &Default::default())?;
    let mut funcs = m
        .funcs
        .entries()
        .filter_map(|(i, d)| matches!(d, FuncDecl::Lazy(..)).then_some(i));
    let mut pieces = vec![];
    let mut parser = Parser::new(0);
    parser.set_features(WasmFeatures::all());
    let mut code = enc::CodeSection::new();
    let mut why = BTreeMap::new();
    let mut stats = BTreeMap::new();
    for pay in parser.parse_all(&raw) {
        let pay = pay?;
        if let Some((s, r)) = pay.as_section() {
            pieces.push((s, r.clone()));
        }
        if let Payload::CodeSectionEntry(body) = pay {
            let f = funcs.next().unwrap();
            let mut flags = 0u8;
            let mut scalar = 0;
            let mut r = body.get_operators_reader()?;
            while !r.eof() {
                let start = r.original_position();
                r.read()?;
                match raw[start] {
                    0x06..=0x0a | 0x18 | 0x19 | 0x1f => flags |= 1,
                    0xfe => flags |= 2,
                    0x28..=0x3e => scalar += 1,
                    0xfc if matches!(raw[start + 1], 8 | 9) => flags |= 4,
                    0x12 | 0x13 | 0x15 => flags |= 8,
                    _ => {}
                }
            }
            let (key, bytes) = if flags == 0 {
                match m.clone_and_expand_body(f).and_then(|mut b| {
                    if opts == "opt" {
                        b.optimize(&Default::default());
                    }
                    if opts == "phi" {
                        b.optimize(&waffle::OptOptions {
                            gvn: false,
                            cprop: false,
                            redundant_blockparams: true,
                        });
                    }
                    if opts == "merge" {
                        b.optimize(&waffle::OptOptions {
                            gvn: false,
                            cprop: false,
                            redundant_blockparams: false,
                        });
                    }
                    b.compile()
                }) {
                    Ok(new) => ("ssa".to_owned(), new.into_raw_body()),
                    Err(e) => {
                        *why.entry(e.to_string().chars().take(64).collect::<String>())
                            .or_insert(0) += 1;
                        ("error".to_owned(), raw[body.range()].to_vec())
                    }
                }
            } else {
                (format!("skip-{flags}"), raw[body.range()].to_vec())
            };
            let e = stats.entry(key).or_insert([0usize; 4]);
            e[0] += 1;
            e[1] += scalar;
            e[2] += body.range().len();
            e[3] += bytes.len();
            code.raw(&bytes);
        }
    }
    assert!(funcs.next().is_none());
    println!("bodies,scalar,in,out: {stats:?} {why:?}");
    let mut out = enc::Module::new();
    for (id, range) in pieces {
        if id == 10 {
            out.section(&code);
        } else {
            out.section(&enc::RawSection {
                id,
                data: &raw[range],
            });
        }
    }
    println!(
        "edge copies (total, identical, emitted bytes, same-slot bytes) {:?}",
        waffle::transfers()
    );
    let bytes = out.finish();
    fs::write(&name, &bytes)?;
    wasmparser::Validator::new_with_features(WasmFeatures::all()).validate_all(&bytes)?;
    println!("validated {} -> {}", raw.len(), bytes.len());
    Ok(())
}
