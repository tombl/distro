cd /w/glib-2.90.3
su t -c 'cd /w/glib-2.90.3 && meson test -C b --no-rebuild -t 3 --num-processes 2 --setup unstable_tests --suite failing --logbase failing' > failing.log 2>&1
grep -E "OK|FAIL|ERROR|SKIP|Ok:|Fail" failing.log
