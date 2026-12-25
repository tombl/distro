.section .init.ramfs,"",@
__irf_start:
.incbin "usr/initramfs_inc_data"
.L__irf_end:
.size __irf_start, .L__irf_end - __irf_start
.section .init.ramfs.info,"",@
.globl __initramfs_size
__initramfs_size:
	.long .L__irf_end - __irf_start
.size __initramfs_size, 4
