seq 100000 > a; gzip -k a; gzip -t a.gz; gzip -dc a.gz | cmp - a; zcat a.gz | tail -1 | grep 100000
