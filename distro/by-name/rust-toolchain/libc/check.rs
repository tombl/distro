use libc::*;
use std::mem::{MaybeUninit, offset_of, size_of};
const _: () = {
    assert!(size_of::<c_long>() == 4);
    assert!(size_of::<time_t>() == 8);
    assert!(size_of::<suseconds_t>() == 8);
    assert!(size_of::<timespec>() == 16);
    assert!(offset_of!(timespec, tv_nsec) == 8);
    assert!(size_of::<timeval>() == 16);
    assert!(offset_of!(timeval, tv_usec) == 8);
    assert!(size_of::<stat>() == 128);
    assert!(offset_of!(stat, st_atime) == 72);
    assert!(offset_of!(stat, st_mtime) == 88);
    assert!(offset_of!(stat, st_ctime) == 104);
    assert!(size_of::<sched_param>() == 48);
    assert!(size_of::<input_event>() == 16);
    assert!(SYS_clock_gettime == 403 && SYS_futex == 422);
    assert!(SO_RCVTIMEO == 66 && SO_SNDTIMEO == 67 && SO_TIMESTAMP == 63);
    assert!(IPC_STAT == 2);
};

fn main() {
    // Taking each address also catches mistaken redirects to legacy
    // __*_time64 symbols at link time.
    #[cfg(feature = "timedjoin")]
    std::hint::black_box(pthread_timedjoin_np as *const ());
    std::hint::black_box((
        clock_nanosleep as *const (),
        aio_suspend as *const (),
        mq_timedreceive as *const (),
        mq_timedsend as *const (),
        gettimeofday as *const (),
    ));

    // SAFETY: Each output is read only after its initializer succeeds.
    unsafe {
        let mut clock = MaybeUninit::uninit();
        assert_eq!(clock_gettime(CLOCK_MONOTONIC, clock.as_mut_ptr()), 0);
        assert!((0..1_000_000_000).contains(&clock.assume_init().tv_nsec));
        let mut info = MaybeUninit::uninit();
        assert_eq!(stat(c"/bin/busybox".as_ptr(), info.as_mut_ptr()), 0);
        assert!(info.assume_init().st_size > 0);
    }
    println!("libc {} passed", env!("CARGO_PKG_VERSION"));
}
