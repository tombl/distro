use std::{
    env, fs,
    io::{BufWriter, Write},
};
fn main() {
    let a: Vec<_> = env::args().collect();
    let b = fs::read(&a[1]).unwrap();
    let t = std::time::Instant::now();
    let res = ll_plan::analyze(&b).unwrap();
    println!(
        "elapsed {:?} sites {} bodies {} lifted {} covered {} pairs {} extra {} missed {}",
        t.elapsed(),
        res.sites,
        res.bodies,
        res.lifted,
        res.covered,
        res.pairs.len(),
        res.extra,
        res.missed
    );
    let mut out = BufWriter::new(fs::File::create(&a[2]).unwrap());
    for p in res.pairs {
        out.write_all(&p.to_le_bytes()).unwrap();
    }
    out.flush().unwrap();
}
