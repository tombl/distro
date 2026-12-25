/* LIBS: -lpng16 -lz -lm */
#include <png.h>
#include <string.h>
int main(void) { png_image im = {.version = PNG_IMAGE_VERSION, .width = 64, .height = 32, .format = PNG_FORMAT_RGBA}; unsigned char a[64*32*4], b[64*32*4]; for (int i = 0; i < sizeof a; i++) a[i] = i % 4 == 3 ? 255 : i;
  if (!png_image_write_to_file(&im, "x.png", 0, a, 0, NULL)) return 1; png_image r = {.version = PNG_IMAGE_VERSION}; if (!png_image_begin_read_from_file(&r, "x.png")) return 2; r.format = PNG_FORMAT_RGBA; if (!png_image_finish_read(&r, NULL, b, 0, NULL)) return 3; return memcmp(a, b, sizeof a) ? 4 : 0; }
