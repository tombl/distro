seq 100000 > a; xz -k a; xz -dc a.xz | cmp - a; xz -l a.xz
