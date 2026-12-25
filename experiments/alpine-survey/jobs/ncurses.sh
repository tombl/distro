export TERM=xterm; test "$(tput cols)" -gt 0; tput setaf 1 | od -c | head -1; infocmp xterm | grep -c kcuu1; infocmp xterm > x.ti; mkdir t; TERMINFO=$PWD/t tic x.ti; ls t/x
