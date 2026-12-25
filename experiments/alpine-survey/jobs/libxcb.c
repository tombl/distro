/* Speaks the X protocol's greeting with a pretend server. LIBS: -lxcb -lXau -lXdmcp -lpthread */
#include <xcb/xcb.h>
#include <pthread.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>
static int sv[2];
static void *server(void *p) { unsigned char q[12], s[8 + 32 + 40 + 8] = {1, 0, 11, 0, 0, 0, (32 + 40) / 4, 0}; read(sv[1], q, 12); s[8+4]=0; s[8+7]=1; s[8+11]=0xff; s[8+12]=0xff; s[8+13]=0x1f; s[8+18]=0xff; s[8+19]=0xff; s[8+20]=1; s[8+32]=9; s[8+32+20]=64; s[8+32+22]=48; write(sv[1], s, 8 + 72); return NULL; }
int main(void) { pthread_t t; socketpair(AF_UNIX, SOCK_STREAM, 0, sv); pthread_create(&t, 0, server, 0); xcb_connection_t *c = xcb_connect_to_fd(sv[0], NULL); if (xcb_connection_has_error(c)) return 1; xcb_screen_t *s = xcb_setup_roots_iterator(xcb_get_setup(c)).data; pthread_join(t, 0); return !(s->root == 9 && s->width_in_pixels == 64 && s->height_in_pixels == 48 && xcb_generate_id(c)); }
