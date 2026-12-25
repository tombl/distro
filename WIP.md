# helix 25.07.1: what's left

Delete this file before merging. helix has never finished building, or run in a
guest. The last build started 105 crates without an error before it was stopped.
crossterm, grep-searcher, most of helix's own crates and the final link were not
reached.

- This branch starts from an older `rust/programs`. Move it first:
  `git rebase --onto origin/rust/programs 32f29dc9`. The only conflict in a
  trial merge was the list in `scripts/apk-repository.ts`: add `"helix"`.
- Build `helix`, and look for `signature mismatch` in the link's output.
- Run `src/pkgs/helix/tests/helix.test.ts`. The file has never run. Most of its
  keys and highlight patterns were checked against a native helix 25.07.1.
- `tree-house-bindings.patch`: C's `ts_query_cursor_set_byte_range` returns
  `bool`, and upstream's Rust declares no result, still in 0.3.2. A trap on
  WebAssembly is expected from the sources, not reproduced.
- helix's `git` feature is off, so there are no change markers or branch name.
  Turning it on needs five older gix crates ported.
- Only the 18 linked grammars highlight. Others can be edited as plain text.
