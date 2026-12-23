# Virtio benchmarks

Measure the virtio core and every device except virtiofs. Run them by hand:
timing on a shared machine is noisy, so they are not checks.

`core.ts` has no kernel. A simulated driver keeps a packed ring full, and what
it times is the host half alone: queue traversal, dispatch, `serveDevice` in a
worker, and each device over the cheapest backend.

```sh
taskset -c 0,2 node bench/virtio/core.ts
```

`guest.ts` boots a machine and runs `guest.c` in it, so it times what a program
gets, including the kernel, page cache and scheduler. It needs the package's
`assets/` in place, and the `lowland/pkgs` build seed to compile `guest.c` the
first time.

```sh
taskset -c 0,2,4,6 node bench/virtio/guest.ts --seed lowland-build-seed.erofs net
```

Both take filters, matched against `group/name`, and `--json FILE`. A filter
for `guest.ts` starts with a group: `baseline`, `block-null`, `block-memory`,
`block-file`, `block-worker`, `entropy`, `console`, `vsock` or `net`. Each value
is the median of several rounds after a discarded warmup.

Pin to separate physical cores and leave their SMT siblings idle.
`queue/simulated driver alone` touches no device, so if it moves between runs
the machine is busy and the other rows cannot be compared.

## Reading the guest results

- `kicks_op` and `irqs_op` are notifications to the host and interrupts to the
  guest per operation.
- `service_us` is the time from a kick reaching the device to the next
  interrupt, so queueing counts when requests overlap.
- `main_busy` is the share of the guest command's wall time the main thread's
  event loop was running, including worker startup.
- Block threads wait until all buffers are ready, then each runs for the
  requested duration. Throughput spans the first start to the last completion.
- The guest clock ticks in 5 us steps. Use `mean_us` for short operations, and
  the percentiles only for long ones.
- `O_DIRECT` fails with `EFAULT` from user memory, so block I/O goes through the
  page cache. Pages are 64 KiB, which makes that the smallest uncached read.
- `block-null` moves no data. Its throughput is not a disk's, it is the limit
  the rest of the path sets.
- The UDP rows talk to a minimal peer and show the NIC. The TCP rows go through
  the JavaScript TCP stack as well.
