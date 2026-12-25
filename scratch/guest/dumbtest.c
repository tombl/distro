// KMS with dumb buffers: mode set, then page flips. Needs neither memfd nor udmabuf.
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>
#include <drm/drm.h>
#include <drm/drm_mode.h>
#include <drm/drm_fourcc.h>
#define DO(x) do { if ((x) < 0) { perror(#x); puts("DUMB FAIL"); return 1; } } while (0)
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
int main(void) {
  int d = open("/dev/dri/card0", O_RDWR); DO(d);
  uint32_t crtc[4], conn[4], enc[4], fb[2];
  struct drm_mode_card_res r = { .crtc_id_ptr = (uintptr_t)crtc, .connector_id_ptr = (uintptr_t)conn, .encoder_id_ptr = (uintptr_t)enc, .count_crtcs = 4, .count_connectors = 4, .count_encoders = 4 };
  DO(ioctl(d, DRM_IOCTL_MODE_GETRESOURCES, &r));
  static struct drm_mode_modeinfo m[64]; struct drm_mode_get_connector c = { .connector_id = conn[0], .modes_ptr = (uintptr_t)m, .count_modes = 64 };
  DO(ioctl(d, DRM_IOCTL_MODE_GETCONNECTOR, &c)); printf("mode %ux%u\n", m[0].hdisplay, m[0].vdisplay);
  for (int i = 0; i < 2; i++) { struct drm_mode_create_dumb b = { .width = m[0].hdisplay, .height = m[0].vdisplay, .bpp = 32 }; DO(ioctl(d, DRM_IOCTL_MODE_CREATE_DUMB, &b));
    struct drm_mode_fb_cmd2 f = { .width = b.width, .height = b.height, .pixel_format = DRM_FORMAT_XRGB8888, .handles = { b.handle }, .pitches = { b.pitch } }; DO(ioctl(d, DRM_IOCTL_MODE_ADDFB2, &f)); fb[i] = f.fb_id; }
  struct drm_mode_crtc s = { .set_connectors_ptr = (uintptr_t)conn, .count_connectors = 1, .crtc_id = crtc[0], .fb_id = fb[0], .mode_valid = 1, .mode = m[0] }; DO(ioctl(d, DRM_IOCTL_MODE_SETCRTC, &s));
  double t = now(); char ev[256];
  for (int i = 0; i < 180; i++) { struct drm_mode_crtc_page_flip p = { .crtc_id = crtc[0], .fb_id = fb[~i & 1], .flags = DRM_MODE_PAGE_FLIP_EVENT }; DO(ioctl(d, DRM_IOCTL_MODE_PAGE_FLIP, &p)); DO(read(d, ev, sizeof ev)); }
  printf("180 flips, %.1f per second\nDUMB PASS\n", 180e3 / (now() - t)); return 0; }
