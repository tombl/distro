cd /t; for f in libffi.*; do timeout 20 ./$f > /tmp/o 2>&1; s=$?; [ $s = 0 ] && echo "PASS $f" || echo "FAIL $s $f $(grep -m1 "can.t call\|CHECK\|losure" /tmp/o | cut -c1-90)"; done
