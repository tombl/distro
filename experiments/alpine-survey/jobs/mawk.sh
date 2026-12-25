test "$(seq 1000 | mawk '{s+=$1} END {print s, length("abc"), toupper("x"), sprintf("%.2f", sin(1))}')" = "500500 3 X 0.84"; test "$(mawk 'BEGIN {"echo piped" | getline x; print x}')" = piped
