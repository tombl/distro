// wlbench anim|input: a 1280x720 wl_shm client. anim redraws fully every frame callback;
// input flips its colour (bit 7 of every channel) for each key or button press.
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <time.h>
#include <wayland-client.h>
#include "xdg-shell-client-protocol.h"
int memfd_create(const char *, unsigned);
enum { W = 1280, H = 720 };
static struct wl_compositor *comp; static struct wl_shm *shm; static struct xdg_wm_base *wm; static struct wl_seat *seat;
static struct wl_surface *surf; static uint32_t *px; static int anim, ready, motions, frames; static uint32_t tick;
static struct buf { struct wl_buffer *b; int fd, busy; } bufs[3];
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static void rel(void *d, struct wl_buffer *b) { ((struct buf *)d)->busy = 0; }
static const struct wl_buffer_listener bl = { rel };
static void draw(void);
static void done(void *d, struct wl_callback *c, uint32_t t) { wl_callback_destroy(c); draw(); }
static const struct wl_callback_listener cl = { done };
static double t0, tw;
static void draw(void) {
  struct buf *b = 0; for (int i = 0; i < 3; i++) if (!bufs[i].busy) { b = &bufs[i]; break; }
  if (!b) { fprintf(stderr, "no free buffer\n"); return; }
  uint32_t v = anim ? (tick * 0x010203) | 0xff000000 : tick & 1 ? 0xffc0c0c0 : 0xff202020; tick++;
  for (int i = 0; i < W * H; i++) px[i] = v;
  double s = now(); if (pwrite(b->fd, px, W * H * 4, 0) != W * H * 4) perror("pwrite"); tw += now() - s;
  wl_surface_attach(surf, b->b, 0, 0); wl_surface_damage(surf, 0, 0, W, H); b->busy = 1;
  if (anim) wl_callback_add_listener(wl_surface_frame(surf), &cl, 0);
  wl_surface_commit(surf);
  if (anim && ++frames == 300) { double t = now(); printf("BENCH %.1f fps, write %.3f ms\n", 300e3 / (t - t0), tw / 300); fflush(stdout); t0 = t; tw = 0; frames = 0; }
}
static void conf(void *d, struct xdg_surface *x, uint32_t s) { xdg_surface_ack_configure(x, s); if (!ready) { ready = 1; t0 = now(); draw(); printf("BENCH READY\n"); fflush(stdout); } }
static const struct xdg_surface_listener xl = { conf };
static void tconf(void *d, struct xdg_toplevel *t, int32_t w, int32_t h, struct wl_array *a) {}
static void tclose(void *d, struct xdg_toplevel *t) { exit(0); }
static const struct xdg_toplevel_listener tl = { .configure = tconf, .close = tclose };
static void ping(void *d, struct xdg_wm_base *w, uint32_t s) { xdg_wm_base_pong(w, s); }
static const struct xdg_wm_base_listener wl = { ping };
static void press(const char *what, uint32_t code, uint32_t state) { if (!anim) printf("%s %u %u\n", what, code, state), fflush(stdout); if (state == 1 && !anim) draw(); }
static void kmap(void *d, struct wl_keyboard *k, uint32_t f, int fd, uint32_t size) { char b[12] = ""; pread(fd, b, 11, 0); printf("keymap %u bytes, starts \"%s\"\n", size, b); fflush(stdout); close(fd); }
static void kenter(void *d, struct wl_keyboard *k, uint32_t s, struct wl_surface *f, struct wl_array *a) { printf("keyboard enter\n"); fflush(stdout); }
static void kleave(void *d, struct wl_keyboard *k, uint32_t s, struct wl_surface *f) {}
static void kkey(void *d, struct wl_keyboard *k, uint32_t s, uint32_t t, uint32_t key, uint32_t st) { press("key", key, st); }
static void kmod(void *d, struct wl_keyboard *k, uint32_t s, uint32_t a, uint32_t b, uint32_t c, uint32_t g) {}
static void krep(void *d, struct wl_keyboard *k, int32_t r, int32_t e) {}
static const struct wl_keyboard_listener kl = { kmap, kenter, kleave, kkey, kmod, krep };
static void penter(void *d, struct wl_pointer *p, uint32_t s, struct wl_surface *f, wl_fixed_t x, wl_fixed_t y) { printf("pointer enter %d %d\n", wl_fixed_to_int(x), wl_fixed_to_int(y)); fflush(stdout); }
static void pleave(void *d, struct wl_pointer *p, uint32_t s, struct wl_surface *f) {}
static void pmotion(void *d, struct wl_pointer *p, uint32_t t, wl_fixed_t x, wl_fixed_t y) { if (motions++ % 50 == 0) printf("motion %d %d\n", wl_fixed_to_int(x), wl_fixed_to_int(y)), fflush(stdout); }
static void pbutton(void *d, struct wl_pointer *p, uint32_t s, uint32_t t, uint32_t b, uint32_t st) { press("button", b, st); }
static void paxis(void *d, struct wl_pointer *p, uint32_t t, uint32_t a, wl_fixed_t v) { printf("axis %u %d\n", a, wl_fixed_to_int(v)); fflush(stdout); }
static const struct wl_pointer_listener pl = { penter, pleave, pmotion, pbutton, paxis };
static void tdown(void *d, struct wl_touch *w, uint32_t s, uint32_t t, struct wl_surface *f, int32_t id, wl_fixed_t x, wl_fixed_t y) { printf("touch down %d at %d %d\n", id, wl_fixed_to_int(x), wl_fixed_to_int(y)); fflush(stdout); draw(); }
static void tup(void *d, struct wl_touch *w, uint32_t s, uint32_t t, int32_t id) { printf("touch up %d\n", id); fflush(stdout); }
static void tmot(void *d, struct wl_touch *w, uint32_t t, int32_t id, wl_fixed_t x, wl_fixed_t y) {}
static void tfr(void *d, struct wl_touch *w) {}
static const struct wl_touch_listener tol = { tdown, tup, tmot, tfr, tfr };
static void caps(void *d, struct wl_seat *s, uint32_t c) {
  static int once; printf("seat caps %u\n", c); fflush(stdout); if (once || (c & 3) != 3) return; once = 1;
  wl_keyboard_add_listener(wl_seat_get_keyboard(s), &kl, 0); wl_pointer_add_listener(wl_seat_get_pointer(s), &pl, 0); if (c & 4) wl_touch_add_listener(wl_seat_get_touch(s), &tol, 0); }
static void sname(void *d, struct wl_seat *s, const char *n) {}
static const struct wl_seat_listener sl = { caps, sname };
static void glob(void *d, struct wl_registry *r, uint32_t n, const char *i, uint32_t v) {
  if (!strcmp(i, "wl_compositor")) comp = wl_registry_bind(r, n, &wl_compositor_interface, 1);
  if (!strcmp(i, "wl_shm")) shm = wl_registry_bind(r, n, &wl_shm_interface, 1);
  if (!strcmp(i, "xdg_wm_base")) wm = wl_registry_bind(r, n, &xdg_wm_base_interface, 1), xdg_wm_base_add_listener(wm, &wl, 0);
  if (!strcmp(i, "wl_seat")) seat = wl_registry_bind(r, n, &wl_seat_interface, 4), wl_seat_add_listener(seat, &sl, 0); }
static void gone(void *d, struct wl_registry *r, uint32_t n) {}
static const struct wl_registry_listener rl = { glob, gone };
int main(int c, char **v) {
  anim = c > 1 && !strcmp(v[1], "anim"); px = malloc(W * H * 4);
  struct wl_display *dpy = wl_display_connect(0); if (!dpy) return perror("connect"), 1;
  wl_registry_add_listener(wl_display_get_registry(dpy), &rl, 0); wl_display_roundtrip(dpy);
  // One pool per buffer. "trunc" shrinks the file under the compositor after 60 frames' time.
  for (int i = 0; i < 3; i++) { bufs[i].fd = memfd_create("wlbench", 1); ftruncate(bufs[i].fd, W * H * 4);
    struct wl_shm_pool *p = wl_shm_create_pool(shm, bufs[i].fd, W * H * 4); bufs[i].b = wl_shm_pool_create_buffer(p, 0, W, H, W * 4, 1); wl_shm_pool_destroy(p); wl_buffer_add_listener(bufs[i].b, &bl, &bufs[i]); }
  surf = wl_compositor_create_surface(comp); struct xdg_surface *xs = xdg_wm_base_get_xdg_surface(wm, surf); xdg_surface_add_listener(xs, &xl, 0);
  xdg_toplevel_add_listener(xdg_surface_get_toplevel(xs), &tl, 0); wl_surface_commit(surf);
  int hostile = c > 2 ? atoi(v[2]) : 0; // frames until misbehaving
  while (wl_display_dispatch(dpy) != -1) if (hostile && tick > hostile) {
    if (!strcmp(v[3], "trunc")) { for (int i = 0; i < 3; i++) ftruncate(bufs[i].fd, 4096); printf("BENCH truncated\n"); fflush(stdout); hostile = 0; }
    else if (!strcmp(v[3], "exit")) { printf("BENCH exiting with a buffer committed\n"); fflush(stdout); _exit(0); }
    else { wl_buffer_destroy(bufs[0].b); wl_buffer_destroy(bufs[1].b); wl_buffer_destroy(bufs[2].b); wl_display_roundtrip(dpy); printf("BENCH destroyed\n"); fflush(stdout); sleep(1); _exit(0); } }
  return perror("dispatch"), 1; }
