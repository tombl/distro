# Exact empty-slot check

The first inverted-tag version can turn a read at 0xffff0000 into a Wasm trap, bypassing the Linux signal path. edge.mjs reproduces that difference against the main transformer. Strict variants must deliver the address and read/write kind to Linux even from a cold slot. The tests also exercise address zero, the last legal page, re-protection, remapping, split loads and stores, nonzero offsets and 33-bit overflow.

For strictneg each slot stores a page end E, where E=0 means invalid. For requested start A and extent N including the immediate, use a widened unsigned comparison of (u64(A) + N - 1 - E) against u64(N - 1 - 65536). The difference is large enough exactly when -65536 + N - 1 <= A + N - 1 - E < 0 in signed arithmetic. This means E-65536 <= A and A+N <= E. Zero cannot authorize even the top page. The byte case reduces to one 64-bit subtraction and compare. No per-site width assumptions survive collisions.

From the workbench root run python3 models/strict/make.py, node models/strict/edge.mjs and models/strict/run. This last script is a short four-sample screen. Every variant retains progress checks and the same 8 KiB budget. The first bank uses virtual page tags, the second 384 read and 128 write sites. All models in a machine must agree on this layout.
