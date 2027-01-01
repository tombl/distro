#!/bin/busybox sh
# Registers QEMU, installed as /bin/qemu-CPU, for programs of other CPUs. Needs CONFIG_BINFMT_MISC.
# printf, not echo: the kernel wants the escapes themselves, and ash expands them in echo.
cd /proc/sys/fs || exit
[ -e binfmt_misc/register ] || mount -t binfmt_misc none binfmt_misc || exit
printf %s ':qemu-aarch64:M::\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\xb7\x00:\xff\xff\xff\xff\xff\xff\xff\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff:/bin/qemu-aarch64:' >binfmt_misc/register
printf %s ':qemu-x86_64:M::\x7fELF\x02\x01\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x02\x00\x3e\x00:\xff\xff\xff\xff\xff\xfe\xfe\x00\xff\xff\xff\xff\xff\xff\xff\xff\xfe\xff\xff\xff:/bin/qemu-x86_64:' >binfmt_misc/register
