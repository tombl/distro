//! Children started while other threads run, in the ways std can't hand to
//! posix_spawn. The child shares the parent's memory until it execs, so these
//! also check that nothing it does shows in the parent.

use std::env;
use std::ffi::{CStr, CString};
use std::io;
use std::os::unix::process::{CommandExt, ExitStatusExt};
use std::panic;
use std::process::{Command, Output};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::thread;

const PARENT: &str = "parent";
// Holds one program, and is only ever in a child's PATH.
const CHILD_PATH: &str = "/tmp/child-path";

static DONE: AtomicBool = AtomicBool::new(false);
static LOOKS: AtomicUsize = AtomicUsize::new(0);
static CHANGES: AtomicUsize = AtomicUsize::new(0);
static SIGNALS: AtomicUsize = AtomicUsize::new(0);
static PANICS: AtomicUsize = AtomicUsize::new(0);

extern "C" {
    static environ: *const *const libc::c_char;
}

extern "C" fn count_signal(_: libc::c_int) {
    SIGNALS.fetch_add(1, Ordering::Relaxed);
}

/// What a child prints about itself.
pub fn report() {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let groups = status.lines().find_map(|line| line.strip_prefix("Groups:"));
    let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };
    let owner = env::var("OWNER").unwrap();
    println!("{owner} {uid}:{gid} [{}]", groups.unwrap().trim());
}

fn reporter() -> Command {
    let mut command = Command::new("/bin/rust-smoke");
    command.arg("--spawn-report");
    command
}

fn printed(output: io::Result<Output>, expected: &str) -> Result<(), String> {
    let output = output.map_err(|error| error.to_string())?;
    let text = String::from_utf8_lossy(&output.stdout);
    if output.status.success() && text.trim_end() == expected {
        Ok(())
    } else {
        Err(format!("{}, printed {text:?}", output.status))
    }
}

fn killed(output: io::Result<Output>, signal: i32) -> Result<(), String> {
    let status = output.map_err(|error| error.to_string())?.status;
    if status.signal() == Some(signal) {
        Ok(())
    } else {
        Err(status.to_string())
    }
}

fn refused(output: io::Result<Output>, kind: io::ErrorKind) -> Result<(), String> {
    match output {
        Err(error) if error.kind() == kind => Ok(()),
        Err(error) => Err(error.to_string()),
        Ok(output) => Err(output.status.to_string()),
    }
}

/// Reads the environment as C code does, without std's lock.
fn watch_environment(start: usize, name: &CStr) {
    while !DONE.load(Ordering::Relaxed) {
        let same = unsafe {
            let value = libc::getenv(name.as_ptr());
            environ as usize == start
                && !value.is_null()
                && CStr::from_ptr(value).to_bytes() == PARENT.as_bytes()
        };
        LOOKS.fetch_add(1, Ordering::Relaxed);
        if !same {
            CHANGES.fetch_add(1, Ordering::Relaxed);
        }
        // A thread that makes no system calls keeps its CPU to itself.
        thread::yield_now();
    }
}

fn many(thread: usize) -> Result<(), String> {
    for child in 0..16 {
        let owner = format!("child-{thread}-{child}");
        let output = Command::new("only-here")
            .arg("--spawn-report")
            .env("PATH", CHILD_PATH)
            .env("OWNER", &owner)
            .output();
        printed(output, &format!("{owner} 0:0 []"))?;
    }
    Ok(())
}

/// A thread in setuid() holds musl's lock on its threads until they have all
/// answered. A child that waits for that lock stops the program for ever.
fn beside_setuid() -> Result<(), String> {
    let done = AtomicBool::new(false);
    thread::scope(|scope| {
        scope.spawn(|| {
            while !done.load(Ordering::Relaxed) {
                unsafe { libc::setuid(0) };
            }
        });
        let result = (0..100).try_for_each(|_| {
            let output = Command::new("/missing").uid(0).output();
            refused(output, io::ErrorKind::NotFound)
        });
        done.store(true, Ordering::Relaxed);
        result
    })
}

pub fn test() {
    env::set_var("OWNER", PARENT);
    std::fs::create_dir_all(CHILD_PATH).unwrap();
    let _ = std::fs::remove_file(format!("{CHILD_PATH}/only-here"));
    std::os::unix::fs::symlink("/bin/rust-smoke", format!("{CHILD_PATH}/only-here")).unwrap();
    unsafe { libc::signal(libc::SIGUSR1, count_signal as *const () as usize) };
    let default_hook = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        PANICS.fetch_add(1, Ordering::Relaxed);
        default_hook(info);
    }));

    let start = unsafe { environ as usize };
    let watcher = thread::spawn(move || {
        watch_environment(start, &CString::new("OWNER").unwrap());
        unsafe { libc::getuid() }
    });
    while LOOKS.load(Ordering::Relaxed) == 0 {
        thread::yield_now();
    }

    let mut results = vec![
        (
            "PATH changed",
            printed(
                Command::new("only-here")
                    .arg("--spawn-report")
                    .env("PATH", format!("/missing:/dev/null:{CHILD_PATH}"))
                    .env("OWNER", "child")
                    .output(),
                "child 0:0 []",
            ),
        ),
        (
            "PATH relative to the child's directory",
            printed(
                Command::new("only-here")
                    .arg("--spawn-report")
                    .env("PATH", ":/missing")
                    .current_dir(CHILD_PATH)
                    .output(),
                "parent 0:0 []",
            ),
        ),
        (
            "PATH without the program",
            refused(
                Command::new("only-here").env("PATH", "/bin").output(),
                io::ErrorKind::NotFound,
            ),
        ),
        (
            "user and group",
            printed(
                reporter().uid(1000).gid(1001).output(),
                "parent 1000:1001 []",
            ),
        ),
        (
            "group",
            printed(reporter().gid(1001).output(), "parent 0:1001 []"),
        ),
        (
            "pre_exec",
            printed(
                unsafe {
                    reporter().pre_exec(|| match libc::syscall(libc::SYS_setgid, 1002) {
                        0 => Ok(()),
                        _ => Err(io::Error::last_os_error()),
                    })
                }
                .output(),
                "parent 0:1002 []",
            ),
        ),
        (
            "pre_exec returning an error",
            refused(
                unsafe { reporter().pre_exec(|| Err(io::Error::from_raw_os_error(libc::EACCES))) }
                    .output(),
                io::ErrorKind::PermissionDenied,
            ),
        ),
        (
            "pre_exec getting a signal",
            killed(
                unsafe {
                    reporter().pre_exec(|| {
                        libc::kill(libc::getpid(), libc::SIGUSR1);
                        Ok(())
                    })
                }
                .output(),
                libc::SIGUSR1,
            ),
        ),
        (
            "pre_exec panicking",
            killed(
                unsafe { reporter().pre_exec(|| panic!("this panic is part of the test")) }
                    .output(),
                libc::SIGABRT,
            ),
        ),
    ];

    let starters: Vec<_> = (0..4).map(|t| thread::spawn(move || many(t))).collect();
    results.extend(
        starters
            .into_iter()
            .map(|starter| ("16 children from one of 4 threads", starter.join().unwrap())),
    );

    results.push(("user, beside setuid()", beside_setuid()));

    // The parent, afterwards.
    let mut check = |name, ok: bool, found: String| {
        results.push((name, if ok { Ok(()) } else { Err(found) }));
    };
    let ids = || unsafe { (libc::getuid(), libc::getgid()) };
    let all = (ids(), thread::spawn(ids).join().unwrap());
    check("parent's user", all == ((0, 0), (0, 0)), format!("{all:?}"));
    check(
        "parent isn't panicking",
        !thread::panicking(),
        "it is".into(),
    );
    let panics = PANICS.load(Ordering::Relaxed);
    check(
        "parent's panic hook",
        panics == 0,
        format!("ran {panics} times"),
    );
    let before = SIGNALS.load(Ordering::Relaxed);
    unsafe { libc::raise(libc::SIGUSR1) };
    let after = SIGNALS.load(Ordering::Relaxed);
    check(
        "parent's signal handler",
        (before, after) == (0, 1),
        format!("{before}, {after}"),
    );
    let error = Command::new("/missing").uid(1000).exec();
    DONE.store(true, Ordering::Relaxed);
    let users = (unsafe { libc::getuid() }, watcher.join().unwrap());
    check(
        "every thread's user, after exec() failed",
        users == (1000, 1000),
        format!("{users:?}, {error}"),
    );
    let (changes, looks) = (
        CHANGES.load(Ordering::Relaxed),
        LOOKS.load(Ordering::Relaxed),
    );
    check(
        "parent's environment",
        changes == 0,
        format!("changed in {changes} of {looks} looks"),
    );

    let mut failures = 0;
    for (name, result) in &results {
        match result {
            Ok(()) => println!("ok: {name}"),
            Err(error) => {
                failures += 1;
                println!("FAILED: {name}: {error}");
            }
        }
    }
    assert_eq!(failures, 0, "of {} checks", results.len());
    println!("SPAWN OK, {looks} looks at the environment");
}
