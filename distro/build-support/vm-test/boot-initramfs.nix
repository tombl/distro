# CUTOVER: goes when the kernel, the guest agent and their tests build from recipes.
{
  busybox,
  mkInitramfs,
}:

mkInitramfs {
  name = "boot-initramfs";
  init = ./boot-init.sh;
  contents = [ busybox ];
}
