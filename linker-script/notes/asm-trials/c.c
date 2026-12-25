__asm__(".section .init.ramfs,\"\",@\n__irf_start:\n.incbin \"usr/initramfs_inc_data\"\n__irf_end:\n.size __irf_start, __irf_end-__irf_start\n");
