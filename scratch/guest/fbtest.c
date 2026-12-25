#include <fcntl.h>
#include <linux/fb.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <unistd.h>
int main(void) {
  int f = open("/dev/fb0", O_RDWR); struct fb_var_screeninfo v; struct fb_fix_screeninfo x;
  if (f < 0 || ioctl(f, FBIOGET_VSCREENINFO, &v) || ioctl(f, FBIOGET_FSCREENINFO, &x)) { perror("fb0"); return 1; }
  printf("fb0 %s %ux%u %ubpp stride %u\n", x.id, v.xres, v.yres, v.bits_per_pixel, x.line_length);
  v.activate = FB_ACTIVATE_NOW | FB_ACTIVATE_FORCE; if (ioctl(f, FBIOPUT_VSCREENINFO, &v)) perror("mode");
  uint32_t *p = malloc(x.line_length);
  for (unsigned y = 0; y < v.yres; y++) {
    for (unsigned i = 0; i < v.xres; i++) p[i] = ((i ^ y) & 255) << 16 | (i * 255 / v.xres) << 8 | (y * 255 / v.yres);
    if (pwrite(f, p, v.xres * 4, (off_t)y * x.line_length) < 0) { perror("write"); return 1; }
  }
  puts("FBTEST DONE"); return 0;
}
