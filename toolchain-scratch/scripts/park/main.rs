// Same thread sequence as rust-smoke before its park_timeout check. "control" joins
// the workers before receiving, so recv() never has to park the main thread.
use std::sync::{mpsc, Arc, Mutex};
use std::{env, thread, time::{Duration, Instant}};
fn main() {
    let control = env::args().nth(1).as_deref() == Some("control");
    let runs: u32 = env::args().nth(2).unwrap().parse().unwrap();
    let (mut early, mut shortest) = (0, Duration::MAX);
    for _ in 0..runs {
        let counter = Arc::new(Mutex::new(0u64));
        let (tx, rx) = mpsc::channel::<(String, u32)>();
        let mut hs: Vec<_> = (0..4).map(|i| { let (c, tx) = (counter.clone(), tx.clone());
            thread::Builder::new().name(format!("worker-{i}")).spawn(move || {
                for _ in 0..10_000 { *c.lock().unwrap() += 1; }
                tx.send((thread::current().name().unwrap().to_owned(), 1)).unwrap();
            }).unwrap() }).collect();
        drop(tx);
        if control { for h in hs.drain(..) { h.join().unwrap(); } }
        for _ in rx {}
        for h in hs { h.join().unwrap(); }
        thread::sleep(Duration::from_millis(5));
        let t = Instant::now();
        thread::park_timeout(Duration::from_millis(5));
        let e = t.elapsed();
        if e < Duration::from_millis(4) { early += 1; shortest = shortest.min(e); }
    }
    println!("{} runs={runs} early={early} shortest_early={shortest:?}", if control {"control"} else {"as in rust-smoke"});
}
