// memfd -> udmabuf -> PRIME -> KMS scanout, with no mmap. Also checks memfd semantics.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>
#include <linux/memfd.h>
#include <linux/udmabuf.h>
int memfd_create(const char *, unsigned);
#ifndef F_SEAL_EXEC
#define F_SEAL_EXEC 0x20
#endif
#include <drm/drm.h>
#include <drm/drm_mode.h>
#include <drm/drm_fourcc.h>

static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
#define TRY(x) ({ long r_ = (x); printf("%-46.46s = %ld%s%s\n", #x, r_, r_ < 0 ? " " : "", r_ < 0 ? strerror(errno) : ""); r_; })

static void memfd_checks(void) {
  char b[16] = "0123456789abcdef";
  int f = memfd_create("t", MFD_CLOEXEC | MFD_ALLOW_SEALING);
  printf("-- memfd\n");
  TRY(ftruncate(f, 200000));
  TRY(pwrite(f, b, 16, 199990));            // grows
  TRY(ftruncate(f, 100));
  TRY(pread(f, b, 16, 92));                 // short read, no SIGBUS
  TRY(pread(f, b, 16, 5000));               // past the end
  TRY(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW));
  TRY(fcntl(f, F_GET_SEALS));
  TRY(ftruncate(f, 50));
  TRY(ftruncate(f, 500));
  TRY(pwrite(f, b, 16, 95));
  TRY(pwrite(f, b, 16, 0));
  TRY(fcntl(f, F_ADD_SEALS, F_SEAL_WRITE | F_SEAL_SEAL));
  TRY(pwrite(f, b, 16, 0));
  TRY(fcntl(f, F_ADD_SEALS, F_SEAL_EXEC));
  close(f);
  int u = open("/dev/udmabuf", O_RDWR | O_CLOEXEC);
  f = memfd_create("u", MFD_CLOEXEC | MFD_ALLOW_SEALING); ftruncate(f, 65536);
  struct udmabuf_create c = { .memfd = f, .size = 65536 };
  TRY(ioctl(u, UDMABUF_CREATE, &c));        // refused: not sealed against shrinking
  TRY(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK));
  int d = TRY(ioctl(u, UDMABUF_CREATE, &c));
  TRY(ftruncate(f, 100));
  close(d); close(f); close(u);
  f = memfd_create("t", MFD_CLOEXEC);
  TRY(fcntl(f, F_ADD_SEALS, F_SEAL_SHRINK));
  close(f);
}

struct buf { int memfd; uint32_t handle, fb; };
static int buffer(int drm, int ud, int w, int h, struct buf *b) {
  size_t size = (w * h * 4 + 65535) & ~65535ul;
  b->memfd = TRY(memfd_create("fb", MFD_CLOEXEC | MFD_ALLOW_SEALING));
  if (TRY(ftruncate(b->memfd, size)) < 0) return -1;
  if (TRY(fcntl(b->memfd, F_ADD_SEALS, F_SEAL_SHRINK)) < 0) return -1;
  struct udmabuf_create c = { .memfd = b->memfd, .flags = UDMABUF_FLAGS_CLOEXEC, .size = size };
  int dmabuf = TRY(ioctl(ud, UDMABUF_CREATE, &c));
  if (dmabuf < 0) return -1;
  struct drm_prime_handle p = { .fd = dmabuf };
  if (TRY(ioctl(drm, DRM_IOCTL_PRIME_FD_TO_HANDLE, &p)) < 0) return -1;
  close(dmabuf);
  b->handle = p.handle;
  struct drm_mode_fb_cmd2 fb = { .width = w, .height = h, .pixel_format = DRM_FORMAT_XRGB8888, .handles = { p.handle }, .pitches = { w * 4 } };
  if (TRY(ioctl(drm, DRM_IOCTL_MODE_ADDFB2, &fb)) < 0) return -1;
  b->fb = fb.fb_id;
  return 0;
}

int main(int argc, char **argv) {
  setvbuf(stdout, 0, _IOLBF, 0);
  memfd_checks();
  printf("-- kms\n");
  int drm = TRY(open("/dev/dri/card0", O_RDWR | O_CLOEXEC));
  int ud = TRY(open("/dev/udmabuf", O_RDWR | O_CLOEXEC));
  if (drm < 0 || ud < 0) return 1;
  uint32_t crtc[4], conn[4], enc[4], fbs[4];
  struct drm_mode_card_res res = { .crtc_id_ptr = (uintptr_t)crtc, .connector_id_ptr = (uintptr_t)conn, .encoder_id_ptr = (uintptr_t)enc, .fb_id_ptr = (uintptr_t)fbs, .count_crtcs = 4, .count_connectors = 4, .count_encoders = 4, .count_fbs = 4 };
  if (TRY(ioctl(drm, DRM_IOCTL_MODE_GETRESOURCES, &res)) < 0) return 1;
  static struct drm_mode_modeinfo modes[64];
  struct drm_mode_get_connector gc = { .connector_id = conn[0] };
  if (TRY(ioctl(drm, DRM_IOCTL_MODE_GETCONNECTOR, &gc)) < 0) return 1;
  gc.count_props = gc.count_encoders = 0; gc.modes_ptr = (uintptr_t)modes;
  if (gc.count_modes > 64) gc.count_modes = 64;
  if (TRY(ioctl(drm, DRM_IOCTL_MODE_GETCONNECTOR, &gc)) < 0) return 1;
  printf("connector %u: %u modes, first %ux%u\n", conn[0], gc.count_modes, modes[0].hdisplay, modes[0].vdisplay);
  int w = modes[0].hdisplay, h = modes[0].vdisplay;
  struct buf b[2];
  for (int i = 0; i < 2; i++) if (buffer(drm, ud, w, h, &b[i])) return 1;
  uint32_t *px = malloc(w * h * 4);
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) px[y * w + x] = (x * 255 / w) << 16 | (y * 255 / h) << 8 | ((x / 40 + y / 40) & 1 ? 0xc0 : 0x20);
  for (int i = 0; i < 2; i++) TRY(pwrite(b[i].memfd, px, w * h * 4, 0));
  struct drm_mode_crtc sc = { .set_connectors_ptr = (uintptr_t)conn, .count_connectors = 1, .crtc_id = crtc[0], .fb_id = b[0].fb, .mode_valid = 1, .mode = modes[0] };
  if (TRY(ioctl(drm, DRM_IOCTL_MODE_SETCRTC, &sc)) < 0) return 1;

  printf("-- copy: pwrite to memfd, pread back (ms)\n");
  static const struct { int w, h; } r[] = { {1, 1}, {16, 16}, {64, 64}, {256, 256}, {1280, 1}, {1280, 16}, {1280, 64}, {1280, 256}, {1280, 720} };
  for (int i = 0; i < 9; i++) {
    int n = r[i].h == 720 ? 200 : 1000; double t = now();
    for (int k = 0; k < n; k++) {
      if (r[i].w == w) pwrite(b[1].memfd, px, w * r[i].h * 4, 0);
      else for (int y = 0; y < r[i].h; y++) pwrite(b[1].memfd, px + y * w, r[i].w * 4, (off_t)y * w * 4);
    }
    double wr = (now() - t) / n; t = now();
    for (int k = 0; k < n; k++) {
      if (r[i].w == w) pread(b[1].memfd, px, w * r[i].h * 4, 0);
      else for (int y = 0; y < r[i].h; y++) pread(b[1].memfd, px + y * w, r[i].w * 4, (off_t)y * w * 4);
    }
    printf("%4dx%-4d write %.4f read %.4f\n", r[i].w, r[i].h, wr, (now() - t) / n);
  }
  printf("-- page flips, full frame redrawn each time\n");
  int frames = argc > 1 ? atoi(argv[1]) : 300; double t0 = now(), copy = 0;
  for (int f = 0; f < frames; f++) {
    struct buf *n = &b[(f + 1) & 1];
    int bx = (f * 8) % (w - 80);
    for (int y = 300; y < 380; y++) for (int x = 0; x < w; x++) px[y * w + x] = x >= bx && x < bx + 80 ? 0xffffff : 0x202020;
    double t = now(); pwrite(n->memfd, px, w * h * 4, 0); copy += now() - t;
    struct drm_mode_crtc_page_flip pf = { .crtc_id = crtc[0], .fb_id = n->fb, .flags = DRM_MODE_PAGE_FLIP_EVENT };
    if (ioctl(drm, DRM_IOCTL_MODE_PAGE_FLIP, &pf) < 0) { perror("flip"); return 1; }
    char ev[256]; if (read(drm, ev, sizeof ev) <= 0) { perror("read"); return 1; }
  }
  double el = now() - t0;
  printf("%d flips in %.0f ms: %.1f fps, copy %.3f ms/frame\n", frames, el, frames * 1e3 / el, copy / frames);
  printf("GPUTEST DONE\n");
  if (argc > 2) pause();
  return 0;
}
