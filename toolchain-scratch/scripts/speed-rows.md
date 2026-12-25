main 9c96aed vs #588 3047b24, one boot each, 2 guest cpus, 3 runs each, median ms (15:47-15:49 UTC, nothing else running)
ash 50 commands 3726 -> 1804; bash 50 commands 3690 -> 3790; bash loop 300k 1286 -> 1242; sort 200k lines 757 -> 582; grep 192 -> 134;
gawk 370 -> 272; sha256sum 243 -> 158; busybox gzip 532 -> 363. xz row dropped (busybox's xz was picked; same on both). python not measured. malloc: see musl#21.
