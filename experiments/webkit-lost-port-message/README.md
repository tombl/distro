# WebKit keeps the memory of a message that a terminated worker sent through a port

A worker posts a `MessagePort` to the page, and a shared `WebAssembly.Memory` to the other end of that port. If the
page terminates the worker before it has handled the message with the port, the memory is never freed. The page
runs out of address space after a few rounds. Posting the memory in the message itself is fine.

    node serve.mjs    # then open http://localhost:5181/

| Playwright WebKit build | Memory in the message | Memory through the port |
| --- | --- | --- |
| 2272 (December 2025) | 60 rounds pass | out of memory in round 16 |
| 2287 (January 2026) | 60 rounds pass | out of memory in round 16 |
| 2370 (Safari 27.2) | 60 rounds pass | out of memory in round 16 |

Not run in Safari itself yet.
