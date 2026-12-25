# VPN-indexed split tag and addend, ordinary page semantics

09:05 UTC. Profile before timing. A packed entry needs a shift and an AND on every hit. A separate tag and displacement allow XOR against the guest pointer with no shift, then an add from memory. On CPUs that fold the memory operand or can issue both loads together, the two instructions saved may be worth the extra L1 load. On pointer chains both loads still depend on the VA. Expect little benefit there. Compare 512 VPN entries with 16-byte slots to a 1024-entry single packed bank in the same 8 KiB budget, and to the existing 512+512 two-bank hit. Check last byte, empty slot for VA zero, spill forms and code size. Check collisions before drawing a conclusion about production.

The private kernel build replaces the two empty VPN-0 sentinels with tag values for VPN 1 in the two words at offsets 0 and 8. Its slot key uses the low nine VPN bits. A VPN-1 value therefore cannot match a lookup in slot zero. All other zeroed slots can only match VPN 0, which looks up slot zero. The existing two-bank kernel and this experimental kernel must never use each other's modules.

## Results

Same plain applet as the 5 pm gate, with all progress checks. Each value is P50 / P90 / maximum ms in a fresh three-boot comparison, 30 observations. These new runs have their own control. Baseline is Linux ed76e9c9838e and the simplified transformer in distro 85b4c760f. Candidate measurements use a Linux build with the new sentinel plus an experimental host. The versioned production source in Linux bd6cbf22bbda and distro a41e9cf32 emits [identical user modules](check.log). Its [four-vCPU tests](v2-guests.log) all passed.

| Applet | Packed tag and displacement | Separate words, direct mapped | Separate words with victim bank |
| --- | ---: | ---: | ---: |
| true | 13.75 / 14.36 / 14.97 | 13.84 / 14.71 / 15.45 | 13.97 / 15.19 / 16.43 |
| grep | 821.78 / 846.07 / 847.93 | 763.68 / 774.45 / 790.73 | 760.82 / 775.43 / 779.71 |
| wc | 321.06 / 328.68 / 335.79 | 308.98 / 313.19 / 317.41 | 307.78 / 313.92 / 315.22 |
| sort | 76.12 / 79.11 / 81.07 | 75.90 / 77.08 / 81.00 | 75.11 / 77.61 / 92.26 |
| gunzip | 25.19 / 26.36 / 27.81 | 25.05 / 26.11 / 26.53 | 25.07 / 26.20 / 27.68 |
| pipeline | 81.94 / 90.31 / 98.95 | 80.83 / 83.94 / 87.50 | 80.95 / 86.03 / 96.58 |

The selected version keeps 256 primary and 512 victim entries per access type. On the pointer ring, two pages 64 MiB apart cost 4.96 ns per link with only the primary and 3.59 ns with the victim bank. Across 1,024 pages it lost some throughput versus the previous packed design, 12.92 vs 11.02 ns per link. Keep that trade-off visible. TurboFan disassembly in splitvictim.asm shows the tag load, XOR and compare, then a displacement load, add and data load. PMU windows recorded 254 instructions per input byte (original 277), 58.9 cycles per byte and 28.4% front-end-bound pipeline slots. The secondary bank's main benefit is preserving common conflict behavior.

See gate, summary.py and the per-boot raw JSONs here. Source trees now implement the versioned layout. For fresh production runs use models/v2 with the ordinary benchmark. The scratch kernel script reproduced the precursor from Linux ed76e9c9838e only. It must not be run on the current tree.
