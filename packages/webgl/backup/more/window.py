def edit(p,pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,s.count(a),a); s=s.replace(a,b)
    open(p,'w').write(s)
g='packages/webgl/guest/'
edit(g+'gbm-lowland.h',[('#include "gl.h"\n','#include "gl.h"\n#include "window.h"\n'),
('''struct gbm_surface {
	struct gbm_device *gbm;
	uint32_t width, height, format, flags;''','''struct gbm_surface {
	struct gl_window base;
	struct gbm_device *gbm;
	uint32_t format, flags;'''),
('''	/* For eglSwapBuffers(): the next buffer's resource, usable from `fd`. A
	 * pointer, so that libEGL does not need libgbm. */
	uint32_t (*next)(struct gbm_surface *surface, int fd);
''','')])
s=open(g+'gbm.c').read()
s=s.replace('static uint32_t next_buffer(struct gbm_surface *surface, int fd)\n{\n','static uint32_t next_buffer(struct gl_window *base, int fd, int interval)\n{\n	struct gbm_surface *surface = (struct gbm_surface *)base;\n	(void)interval;\n')
s=s.replace('gbm_bo_create(surface->gbm, surface->width, surface->height,\n						  surface->format','gbm_bo_create(surface->gbm, base->width, base->height,\n						  surface->format')
a=s.index('	*surface = (struct gbm_surface){'); b=s.index('return surface;',a)
s=s[:a]+'''	*surface = (struct gbm_surface){ .base = { width, height, next_buffer, NULL }, .gbm = gbm,
					 .format = format, .flags = flags, .front = -1 };
	'''+s[b:]
open(g+'gbm.c','w').write(s)
edit(g+'egl.c',[('#include "gbm-lowland.h"\n','#include <gbm.h>\n#include "gl.h"\n#include "window.h"\n'),
('	struct gbm_surface *gbm;\n};','	struct gl_window *window;\n};'),
('/* On the GBM platform a window is a gbm_surface. Otherwise','/* On GBM and Wayland a window is a gl_window. Otherwise'),
('static bool gbm_platform;','static enum { FBDEV, GBM, WAYLAND } platform_type;'),
('''	/* Only GBM has something to pass here. */
	gbm_platform = native != EGL_DEFAULT_DISPLAY;''','''	/* A wl_display and a gbm_device look alike here, and only the visual id
	 * depends on which it is. */
	platform_type = native == EGL_DEFAULT_DISPLAY ? FBDEV : GBM;'''),
('	gbm_platform = platform == EGL_PLATFORM_GBM_KHR;','	platform_type = platform == EGL_PLATFORM_GBM_KHR ? GBM : platform == EGL_PLATFORM_WAYLAND_KHR ? WAYLAND : FBDEV;'),
('!gbm_platform ? 0','platform_type != GBM ? 0'),
('''	if (gbm_platform) {
		struct gbm_surface *gbm = (void *)window;
		struct surface *surface = create_surface(gbm->width, gbm->height);
		surface->gbm = gbm;
		return surface;''','''	if (platform_type != FBDEV) {
		struct gl_window *native = (void *)window;
		struct surface *surface = create_surface(native->width, native->height);
		surface->window = native;
		return surface;'''),
('EGLBoolean eglSwapInterval(EGLDisplay dpy, EGLint interval) { (void)dpy, (void)interval; return EGL_TRUE; }','''
EGLBoolean eglSwapInterval(EGLDisplay dpy, EGLint interval)
{
	(void)dpy;
	swap_interval = interval;
	return EGL_TRUE;
}'''),
('static GLuint next_surface = 1;','static GLuint next_surface = 1;\nstatic int swap_interval = 1;'),
('''	uint32_t resource = 0;
	struct gbm_surface *gbm = current_surface->gbm;
	if (gbm && !(resource = gbm->next(gbm, gl_current()->transport->drm_fd)))
		return fail(EGL_BAD_ALLOC);
	gl_swap(gl_current(), current_surface->id, resource);
''','''	struct surface *surface = current_surface;
	struct gl_window *window = surface->window;
	if (!window) {
		gl_swap(gl_current(), surface->id, 0);
		return EGL_TRUE;
	}
	int width = window->width, height = window->height;
	uint32_t resource = window->next(window, gl_current()->transport->drm_fd, swap_interval);
	if (!resource)
		return fail(EGL_BAD_ALLOC);
	gl_swap(gl_current(), surface->id, resource);
	if (window->swapped)
		window->swapped(window);
	if (surface->width != width || surface->height != height) {
		surface->width = width;
		surface->height = height;
		gl_destroy_surface(surface->id);
		gl_surface(surface->id, width, height);
		gl_bind_surface(surface->id);
	}
'''),
('"EGL_MESA_platform_gbm ','"EGL_MESA_platform_gbm EGL_KHR_platform_wayland EGL_EXT_platform_wayland "\n			     "'),
('"EGL_EXT_image_dma_buf_import EGL','"EGL_EXT_image_dma_buf_import EGL_EXT_image_dma_buf_import_modifiers EGL'),
('''static EGLImage create_image_khr(''','''/* The host reads these formats' bytes only from its own buffers, so their order
 * in memory never shows. */
static const EGLint formats[] = { DRM_FORMAT_ARGB8888, DRM_FORMAT_XRGB8888, DRM_FORMAT_ABGR8888,
				  DRM_FORMAT_XBGR8888 };

static EGLBoolean query_formats(EGLDisplay dpy, EGLint size, EGLint *out, EGLint *count)
{
	(void)dpy;
	*count = sizeof(formats) / sizeof(*formats);
	if (size && size < *count)
		*count = size;
	if (size)
		memcpy(out, formats, *count * sizeof(*formats));
	return EGL_TRUE;
}

static EGLBoolean query_modifiers(EGLDisplay dpy, EGLint format, EGLint size, EGLuint64KHR *modifiers,
				  EGLBoolean *external_only, EGLint *count)
{
	(void)dpy, (void)format;
	*count = 1;
	if (size && modifiers)
		modifiers[0] = DRM_FORMAT_MOD_LINEAR;
	if (size && external_only)
		external_only[0] = EGL_FALSE;
	return EGL_TRUE;
}

static EGLImage create_image_khr('''),
('		{ "eglDupNativeFenceFDANDROID"','''		{ "eglQueryDmaBufFormatsEXT", (void *)query_formats },
		{ "eglQueryDmaBufModifiersEXT", (void *)query_modifiers },
		{ "eglCreatePlatformWindowSurfaceEXT", (void *)eglCreatePlatformWindowSurface },
		{ "eglDupNativeFenceFDANDROID"'''),
('#include <fcntl.h>','#include <drm-uapi/drm_fourcc.h>\n#include <fcntl.h>'),
])
# host: BGRA, external textures
edit('packages/webgl/host/lowland-gl.js',[('"GL_OES_EGL_image"];','"GL_OES_EGL_image", "GL_OES_EGL_image_external",\n      "GL_EXT_texture_format_BGRA8888", "GL_EXT_unpack_subimage"];'),
('''  $lg_translate: (shader) => {''','''  // External textures are ordinary ones here.
  $lg_target: (p) => { if (HEAP32[p + 1] === 0x8d65) HEAP32[p + 1] = 0x0de1; },
  // WebGL has no BGRA, so swaps the channels of an upload's inline pixels.
  $lg_bgra: (p, length) => {
    if (HEAP32[p + 7] !== 0x80e1) return;
    HEAP32[p + 7] = 0x1908;
    if (HEAP32[p + 3] === 0x80e1) HEAP32[p + 3] = 0x1908;
    const offset = HEAP32[p + 10];
    if (HEAP32[p + 9] === 0 || !offset) return;
    for (let i = p + (offset >> 2); i < p + length; i++) {
      const pixel = HEAPU32[i];
      HEAPU32[i] = (pixel & 0xff00ff00) | ((pixel >>> 16) & 0xff) | ((pixel & 0xff) << 16);
    }
  },
  $lg_translate: (shader) => {'''),
('"#define texture2DGradEXT textureGrad",','"#define texture2DGradEXT textureGrad", "#define samplerExternalOES sampler2D",')])
edit('packages/webgl/generate.mjs',[('''  const call = `_${name}''','''  const before = /^(glBindTexture|glTexParameter\\w+|lgImageTexture)$/.test(name) ? "lg_target(p); "
    : /^glTex(Sub)?Image2D$/.test(name) ? "lg_bgra(p, header >>> 10); " : "";
  const call = `_${name}'''),('case ${opcode}: ${body}','case ${opcode}: ${before}${body}'),('"$lg_sized", ${guest','"$lg_sized", "$lg_target", "$lg_bgra", ${guest')])
s=open('packages/webgl/build.sh').read()
s=s.replace('#   GUEST_CC,','#   WAYLAND    libwayland\'s prefix; WAYLAND_PROTOCOLS and wayland-scanner in PATH\n#              (libwayland-egl is left out without it)\n#   GUEST_CC,')
s=s.replace('for file in gles egl transport drm gbm; do','''files="gles egl transport drm gbm"
if [ -n "${WAYLAND:-}" ]; then
  xml=$WAYLAND_PROTOCOLS/share/wayland-protocols/stable/linux-dmabuf/linux-dmabuf-v1.xml
  wayland-scanner client-header "$xml" "$out/linux-dmabuf-v1-client-protocol.h"
  wayland-scanner private-code "$xml" "$out/linux-dmabuf-v1.c"
  "$GUEST_CC" -O2 -I"$WAYLAND/include" -c "$out/linux-dmabuf-v1.c" -o "$out/linux-dmabuf-v1.o"
  files="$files wayland-egl"
fi
for file in $files; do''')
s=s.replace('-I"$GBM_HEADERS" -c','-I"$GBM_HEADERS" \\\n    -I"$out" ${WAYLAND:+-I"$WAYLAND/include"} -c')
s=s.replace('echo \'int main','[ -z "${WAYLAND:-}" ] || "$GUEST_AR" rcs "$out/libwayland-egl.a" "$out/wayland-egl.o" "$out/linux-dmabuf-v1.o"\necho \'int main')
open('packages/webgl/build.sh','w').write(s)
