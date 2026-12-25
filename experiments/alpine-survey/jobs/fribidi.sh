printf 'abc \327\251\327\234\327\225\327\235\n' | fribidi --nopad | od -An -tx1 | tr -d ' \n' | grep 616263
