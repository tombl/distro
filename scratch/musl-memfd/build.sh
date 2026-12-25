#!/bin/bash
# builds memfdhdr.c with distro#588's SDK: against its own musl (must fail), then against the new one
S=/home/user/workspace/repo/.amp/in/orb-backup/musl-memfd; M=$(readlink -f /tmp/musl-new)
echo "CC: $($CC --version | head -1)"
echo "== #588's musl"; $CC -O2 -o /tmp/memfdhdr.old $S/memfdhdr.c 2>&1 | grep error | head -4
echo "== new musl"; $CC -O2 -Wall -Werror=implicit-function-declaration -isystem $M/include -L$M/lib -Wl,-Map=/tmp/memfdhdr.map -o /tmp/memfdhdr $S/memfdhdr.c && ls -l /tmp/memfdhdr
grep -m2 'memfd_create' /tmp/memfdhdr.map
echo "== configure-style link check without a declaration, old musl"; echo 'char memfd_create(); int main(){return memfd_create();}' > /tmp/c.c; $CC -o /tmp/c.out /tmp/c.c && echo links
echo "== C++, and with linux/memfd.h"; printf '#include <sys/mman.h>\n#include <linux/memfd.h>\nint main(){return memfd_create("a",MFD_CLOEXEC);}\n' > /tmp/t.cpp; $CXX -Wall -Werror -isystem $M/include -c -o /tmp/t.o /tmp/t.cpp && echo ok
echo "== hidden without _GNU_SOURCE; mmap still hidden"; printf '#include <sys/mman.h>\nint x=MFD_CLOEXEC;\n' > /tmp/u.c; $CC -std=c11 -isystem $M/include -c -o /tmp/u.o /tmp/u.c 2>&1 | grep -c error
printf '#define _GNU_SOURCE\n#include <sys/mman.h>\nvoid*p(void){return mmap(0,1,0,0,0,0);}\n' > /tmp/w.c; $CC -isystem $M/include -c -o /tmp/w.o /tmp/w.c 2>&1 | grep error
