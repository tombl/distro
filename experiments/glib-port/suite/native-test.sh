cd /w/glib-2.90.3
adduser -D t 2>/dev/null; chown -R t b
su t -c 'cd /w/glib-2.90.3 && meson test -C b --no-rebuild -t 3 --num-processes 3 --no-suite performance' > test.log 2>&1
tail -20 test.log
