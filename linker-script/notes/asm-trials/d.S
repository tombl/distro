.section .init.ramfs,"",@
__irf_start:
.incbin "usr/initramfs_inc_data"
__irf_end:
.section .init.ramfs.info,"",@
.globl __initramfs_size
.type __initramfs_size,@object
__initramfs_size:
	.long __irf_end - __irf_start
.size __initramfs_size, 4
