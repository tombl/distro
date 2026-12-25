/* LIBS: -I/pixman-1 -lpixman-1 -lm -lpthread */
#include <pixman.h>
#include <stdint.h>
int main(void) { static uint32_t d[64*64]; pixman_image_t *i = pixman_image_create_bits(PIXMAN_a8r8g8b8, 64, 64, d, 256); pixman_color_t w = {0xffff,0xffff,0xffff,0xffff}, r = {0x8000,0,0,0x8000}; pixman_box32_t b = {0,0,64,64}; pixman_image_fill_boxes(PIXMAN_OP_SRC, i, &w, 1, &b); pixman_image_t *s = pixman_image_create_solid_fill(&r); pixman_image_composite32(PIXMAN_OP_OVER, s, 0, i, 0,0,0,0, 0,0, 32, 64); return !(d[0] == 0xffff7f7f && d[40] == 0xffffffff); }
