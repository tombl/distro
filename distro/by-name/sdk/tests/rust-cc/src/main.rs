unsafe extern "C" {
    fn mode_offset() -> usize;
}

fn main() {
    assert_eq!(
        unsafe { mode_offset() },
        std::mem::offset_of!(libc::stat, st_mode)
    );
    println!("C and Rust agree on stat");
}
