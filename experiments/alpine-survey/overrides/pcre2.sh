# Without pcre2grep's callouts that start programs, and without the program pcre2test, which wants libedit.
build() { ./configure --build=$CBUILD --host=$CHOST --prefix=/usr --enable-pcre2-16 --enable-pcre2-32 --disable-pcre2grep-callout-fork --disable-shared; make; }
