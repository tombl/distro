# PHP: what's left

Delete this file when the package is done.

**State:** the recipe, `patches/wasm.patch` and `tests/` are written. Nothing has
been compiled for wasm, so expect errors in configure, the compile and the link.

## Known

- `core.php` and `processes.php` pass with a native PHP 8.6.1, apart from what is
  meant to differ (32-bit integers, readline, no fork). `php.test.ts` has never
  run: it adds PHP's own web server, and Composer 2.11.4.
- Native baseline for PHP's tests: every 8th `.phpt` file in sorted order, 1,989
  of 15,916. 1,840 passed, 149 were skipped, none failed. That build had the
  recipe's configure options, but no readline.
- The recipe leaves the 24,000 `.phpt` files out when it unpacks. Each small file
  takes a 64 KiB page in the build machine, 1.5 GB in all, and the first builds
  ran out of memory. To run the tests in a guest, put them in the image instead.
- A build machine grew past 4 GB on the host. The last try had the kernel's memory
  limited to 2.5 GiB (`KERNEL_MEMORY_MAXIMUM_PAGES` in `src/machine/index.ts`, not
  committed). It was stopped while building OpenSSL, for lack of time.

## The patch

- The Zend allocator gets its chunks from posix_memalign() instead of mmap().
- Every fiber has a thread, because wasm can't switch stacks. See
  `Zend/zend_fibers_wasm.h`. One runs at a time. Untested.
- pcntl_fork() fails with ENOSYS, and opcache's preloading can't start a process.
- `configure` is patched directly, so running autoconf would lose that change.

## To do

1. Build it, and run `php.test.ts`.
2. Look for indirect calls through another function type: those trap.
3. Check opcache. Without shared memory, configure warns and turns it off.
4. Run the same `.phpt` sample in a guest and compare it with native.
5. Consider the extensions left out: dom, simplexml, xml, xmlreader and xmlwriter
   need libxml2, and mbstring's regular expressions need oniguruma. Both have
   recipes on `programs/tools-and-libraries`.
