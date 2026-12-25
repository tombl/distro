# How many address checks could one translation per frame or argument remove?

I analyzed the [saved trace](../loops/README.md) of the MMU-native Clang running `clang -fsyntax-only sqlite3.i`. No command was retimed. To reproduce, run `./analyze` in this directory. This reads the two files in [inputs.sha256](inputs.sha256) and checks the exact total and analyzed counts against [the earlier classification](../loops/out/loops.json).

The [reader](src/main.rs) links each scalar site to an SSA value in the existing WAFFLE analysis, follows copies, and strips up to eight additions and subtractions of integer constants on the right. The histogram weights each site by its observed executions. In this image global 0 starts at 8 MiB and is the stack pointer. This is a classification of where an address expression came from. There is no assumption that the caller passed a valid pointer or that every offset stayed inside a frame. The guest can write the stack pointer. An argument could refer to an object on a caller's stack. An address loaded from memory could also point there.

| Source in this function | Scalar operations | Minimum checks under the model | Most checks removable |
| --- | ---: | ---: | ---: |
| Stack pointer plus constants | 103,512,464 | 14,322,891 | 89,189,573 |
| Formal argument plus constants | 168,468,394 | 62,365,369 | 106,103,025 |
| All other sources | 222,233,890 | unchanged | 0 |

The [source counts](clang.tsv) cover 494,214,748 operations. The [bound](report.log) assumes at least one check per invoked frame using its stack and one per used parameter in that invocation. It gives every such check unlimited reach within the function, across branches, other calls, changes in permissions, polls and page boundaries. For each function and group, an instruction outside all Wasm loops can execute at most once per invocation. The busiest such site's count therefore bounds the required number of checks from below. Groups used exclusively in loops get zero required checks. We sum these minima over distinct groups. This deliberately favors check removal.

At most 195,292,598 checks (39.52% of all scalar accesses) could disappear under those assumptions, relative to one check per scalar access. This is neither a percentage of elapsed time nor an incremental gain over earlier grouping. A design that passes validated spans across function boundaries or uses one check for multiple parameters changes the model. Nothing here shows its coverage. The separate [older binary's page histogram](../placement.log) measures where accesses landed. Its totals cannot be subtracted from these.
