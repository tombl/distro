mkdir -p /tmp/cache; fc-list --version; fc-match -s sans > out || cat out; fc-pattern 'Foo-12:bold' | tee p; grep -q 'family: "Foo"' p; grep -q 'size: 12' p
fc-cat -V; fc-cache -v | tail -n 1 | grep succeeded
