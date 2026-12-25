#!/bin/sh
# What a configure script does, 8 times over: write a test, look through it, keep an answer.
cd /tmp; : > config.cache
i=0
while [ $i -lt 8 ]; do
  cat > conftest.c <<X
#include <stdio.h>
int have_$i(void) { return $i; }
X
  name=$(sed -n 's/^int \([a-z0-9_]*\).*/\1/p' conftest.c)
  if grep -q "have_$i" conftest.c; then ans=yes; else ans=no; fi
  n=$(expr $i + 1)
  echo "$name=$ans" | tr a-z A-Z >> config.cache
  rm -f conftest.c
  i=$n
done
md5sum config.cache
