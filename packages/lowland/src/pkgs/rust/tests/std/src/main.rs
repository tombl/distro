mod spawn;

use std::env;
use std::fs;
use std::io::{Read, Write};
use std::mem::{align_of, size_of};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

thread_local! {
    static TLS_COUNTER: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

static ATOMIC: AtomicUsize = AtomicUsize::new(0);

// std leaks thread-local values at thread exit on wasm unless the platform
// runs pthread key destructors; count drops to prove it does.
static TLS_DROPS: AtomicUsize = AtomicUsize::new(0);

struct CountDrop;

impl Drop for CountDrop {
    fn drop(&mut self) {
        TLS_DROPS.fetch_add(1, Ordering::Relaxed);
    }
}

thread_local! {
    static TLS_DROP: CountDrop = const { CountDrop };
}

fn process_child(args: &[String]) -> bool {
    match args.get(1).map(String::as_str) {
        Some("--process-child") => {
            let mut stdin = String::new();
            std::io::stdin().read_to_string(&mut stdin).unwrap();
            println!("argv={:?}", &args[2..]);
            println!("env={}", env::var("RUST_SPAWN_ENV").unwrap());
            println!("cwd={}", env::current_dir().unwrap().display());
            println!("stdin={stdin}");
            eprintln!("child stderr");
            true
        }
        Some("--process-exit") => {
            std::process::exit(37);
        }
        Some("--process-exec") => {
            let error = Command::new("/bin/busybox")
                .args(["printf", "EXEC OK"])
                .exec();
            panic!("exec failed: {error}");
        }
        Some("--spawn-report") => {
            spawn::report();
            true
        }
        Some("--spawn-from-threads") => {
            spawn::test();
            true
        }
        _ => false,
    }
}

fn test_process() {
    println!("testing std::process::Command through posix_spawn...");

    let mut child = Command::new("/usr/bin/rust-smoke")
        .args(["--process-child", "plain", "two words"])
        .env("RUST_SPAWN_ENV", "env value")
        .current_dir("/tmp")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"piped input")
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{:?}", output.status);
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        "argv=[\"plain\", \"two words\"]\nenv=env value\ncwd=/tmp\nstdin=piped input\n"
    );
    assert_eq!(
        String::from_utf8(output.stderr).unwrap(),
        "child stderr\n"
    );

    for iteration in 0..32 {
        assert!(
            Command::new("/bin/busybox")
                .arg("true")
                .status()
                .unwrap_or_else(|error| panic!("spawn {iteration} failed: {error}"))
                .success()
        );
    }

    let missing = Command::new("/definitely/missing-rust-command")
        .spawn()
        .unwrap_err();
    assert_eq!(missing.kind(), std::io::ErrorKind::NotFound, "{missing}");

    let status = Command::new("/usr/bin/rust-smoke")
        .arg("--process-exit")
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(37));

    let spawn_threads: Vec<_> = (0..4)
        .map(|_| {
            thread::spawn(|| {
                for _ in 0..16 {
                    let status = Command::new("/bin/busybox")
                        .arg("true")
                        .status()
                        .unwrap();
                    assert!(status.success());
                }
            })
        })
        .collect();
    for handle in spawn_threads {
        handle.join().unwrap();
    }

    let uid_child = Command::new("/bin/busybox")
        .args(["printf", "UID OK"])
        .uid(unsafe { libc::getuid() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let uid_output = uid_child.wait_with_output().unwrap();
    assert!(uid_output.status.success());
    assert_eq!(uid_output.stdout, b"UID OK");
    assert!(uid_output.stderr.is_empty());

    let pre_exec_child = unsafe {
        Command::new("/bin/busybox")
            .arg("true")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .pre_exec(|| {
                let message = b"PRE_EXEC OK\n";
                let written = libc::write(
                    libc::STDERR_FILENO,
                    message.as_ptr().cast(),
                    message.len(),
                );
                if written == message.len() as isize {
                    Ok(())
                } else {
                    Err(std::io::Error::last_os_error())
                }
            })
            .spawn()
            .unwrap()
    };
    let pre_exec_output = pre_exec_child.wait_with_output().unwrap();
    assert!(pre_exec_output.status.success());
    assert_eq!(pre_exec_output.stderr, b"PRE_EXEC OK\n");

    // posix_spawnp resolves the executable with the parent's PATH, so a PATH
    // supplied only to the child requires the fork/exec fallback to preserve
    // Command's established behavior.
    let child_path_status = Command::new("true")
        .env("PATH", "/bin")
        .status()
        .unwrap();
    assert!(child_path_status.success());

    println!("PROCESS OK");
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if process_child(&args) {
        return;
    }

    println!("hello from rust on wasm linux!");
    println!("args: {args:?}");
    assert_eq!(&args[1..], ["one", "two", "three"]);

    // core and a consumer's libc crate must agree on the port's ILP32/time64
    // ABI. SYS_futex distinguishes this port's asm-generic table from WALI's
    // x86_64-like syscall table, so this also proves Cargo used the path
    // override rather than the registry source from Cargo.lock.
    assert_eq!(size_of::<std::ffi::c_long>(), 4);
    assert_eq!(size_of::<libc::c_long>(), 4);
    assert_eq!(size_of::<libc::time_t>(), 8);
    assert_eq!(size_of::<libc::timespec>(), 16);
    assert_eq!(size_of::<libc::max_align_t>(), 32);
    assert_eq!(align_of::<libc::max_align_t>(), 16);
    assert_eq!(libc::SYS_futex, 422);
    assert_eq!(libc::SO_RCVTIMEO, 66);

    // Exercise std's libc::stat layout rather than only proving that the
    // executable links. A bad layout can return plausible but corrupt fields.
    let path = "/rust-smoke-file";
    fs::write(path, b"rust stat ok").unwrap();
    assert_eq!(fs::read(path).unwrap(), b"rust stat ok");
    assert_eq!(fs::metadata(path).unwrap().len(), 12);

    // std assumes wasm32 has no OS and refuses to duplicate descriptors
    // unless patched. A clone shares the file offset with the original.
    {
        use std::io::{Seek, SeekFrom};
        let mut file = fs::File::open(path).unwrap();
        let mut clone = file.try_clone().unwrap();
        file.seek(SeekFrom::Start(5)).unwrap();
        let mut rest = String::new();
        clone.read_to_string(&mut rest).unwrap();
        assert_eq!(rest, "stat ok");
    }
    fs::remove_file(path).unwrap();

    let n_threads = 4;
    let iters = 10_000;
    println!("spawning {n_threads} threads x {iters} mutex increments...");

    let counter = Arc::new(Mutex::new(0u64));
    let (tx, rx) = mpsc::channel::<(String, u32)>();
    let start = Instant::now();

    let handles: Vec<_> = (0..n_threads)
        .map(|i| {
            let counter = Arc::clone(&counter);
            let tx = tx.clone();
            thread::Builder::new()
                .name(format!("worker-{i}"))
                .spawn(move || {
                    for _ in 0..iters {
                        *counter.lock().unwrap() += 1;
                        ATOMIC.fetch_add(1, Ordering::Relaxed);
                        TLS_COUNTER.with(|c| c.set(c.get() + 1));
                    }
                    let tls = TLS_COUNTER.with(|c| c.get());
                    TLS_DROP.with(|_| {});
                    tx.send((thread::current().name().unwrap().to_owned(), tls))
                        .unwrap();
                    i as u64
                })
                .unwrap()
        })
        .collect();
    drop(tx);

    for (name, tls) in rx {
        println!("recv: {name} finished, tls={tls}");
        assert_eq!(tls, iters as u32, "worker TLS count wrong");
    }

    let mut sum = 0;
    for h in handles {
        sum += h.join().unwrap();
    }
    let total = *counter.lock().unwrap();
    let atomic = ATOMIC.load(Ordering::Relaxed);
    println!("joined all: sum={sum} mutex_count={total} atomic_count={atomic}");
    assert_eq!(total, (n_threads * iters) as u64, "mutex count wrong");
    assert_eq!(atomic, n_threads * iters, "atomic count wrong");
    let main_tls = TLS_COUNTER.with(|c| c.get());
    assert_eq!(main_tls, 0, "main thread TLS should be untouched");
    // pthread_join returns after the thread's key destructors have run.
    let tls_drops = TLS_DROPS.load(Ordering::Relaxed);
    println!("thread-local destructors run: {tls_drops}");
    assert_eq!(tls_drops, n_threads, "thread-local destructors did not run");

    // timed futex waits: sleep and park_timeout must actually take ~their duration
    let t0 = Instant::now();
    thread::sleep(Duration::from_millis(100));
    let slept = t0.elapsed();
    println!("sleep(100ms) took {slept:?}");
    assert!(slept >= Duration::from_millis(90), "sleep returned early: {slept:?}");

    let t0 = Instant::now();
    thread::park_timeout(Duration::from_millis(100));
    let parked = t0.elapsed();
    println!("park_timeout(100ms) took {parked:?}");
    assert!(
        parked >= Duration::from_millis(90),
        "park_timeout returned early: {parked:?} (time64 futex ABI bug?)"
    );

    // A socket's timeouts have an option for each size of time_t. The kernel
    // reads half of the seconds as microseconds if std picks the wrong one.
    {
        let (mut socket, _peer) = UnixStream::pair().unwrap();
        let timeout = Duration::from_millis(300);
        socket.set_read_timeout(Some(timeout)).unwrap();
        assert_eq!(socket.read_timeout().unwrap(), Some(timeout));
        let t0 = Instant::now();
        let error = socket.read(&mut [0]).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock);
        let waited = t0.elapsed();
        println!("read with a 300ms timeout took {waited:?}");
        assert!(waited >= Duration::from_millis(290), "read returned early: {waited:?}");
    }

    // scoped threads borrow from the stack
    let data = vec![1u64, 2, 3, 4];
    let scoped_sum: u64 = thread::scope(|s| {
        let handles: Vec<_> = data
            .chunks(2)
            .map(|chunk| s.spawn(move || chunk.iter().sum::<u64>()))
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).sum()
    });
    assert_eq!(scoped_sum, 10);
    println!("scoped threads: sum={scoped_sum}");

    test_process();

    println!("total elapsed: {:?}", start.elapsed());
    println!("THREADS OK");
}
