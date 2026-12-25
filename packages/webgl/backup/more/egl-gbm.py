import re
p='packages/webgl/guest/'
s=open(p+'egl.c').read()
def r(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
r('#include "gl.h"\n','#include "gbm-lowland.h"\n')
r('''	EGLContext owner; /* the context that created it on the host */
''','''	EGLContext owner; /* the context that created it on the host */
	struct gbm_surface *gbm;
''')
r('''/* A window is NULL for the default size, or Mali's fbdev_window. */''','''/* On the GBM platform a window is a gbm_surface. Otherwise it is NULL for the
 * default size, or Mali's fbdev_window. */''')
r('''static int display_storage, config_storage;
''','''static int display_storage, config_storage;
static bool gbm_platform;
''')
r('''EGLDisplay eglGetDisplay(EGLNativeDisplayType native) { (void)native; return DISPLAY; }
''','''
EGLDisplay eglGetDisplay(EGLNativeDisplayType native)
{
	/* Only GBM has something to pass here. */
	gbm_platform = native != EGL_DEFAULT_DISPLAY;
	return DISPLAY;
}
''')
r('''	(void)platform, (void)native, (void)attribs;
	return DISPLAY;''','''	(void)native, (void)attribs;
	gbm_platform = platform == EGL_PLATFORM_GBM_KHR;
	return DISPLAY;''')
r('"EGL_EXT_client_extensions EGL_EXT_platform_base EGL_MESA_platform_surfaceless"','"EGL_EXT_client_extensions EGL_EXT_platform_base EGL_KHR_platform_gbm "\n			     "EGL_MESA_platform_gbm EGL_MESA_platform_surfaceless"')
r('''	case EGL_CONFIG_ID: *value = 1; break;
	case EGL_CONFIG_CAVEAT''','''	case EGL_CONFIG_ID: *value = 1; break;
	case EGL_NATIVE_VISUAL_ID: *value = gbm_platform ? GBM_FORMAT_ARGB8888 : 0; break;
	case EGL_CONFIG_CAVEAT''')
r('''	(void)dpy, (void)config, (void)attribs;
	return fbdev ?''','''	(void)dpy, (void)config, (void)attribs;
	if (gbm_platform) {
		struct gbm_surface *gbm = (void *)window;
		struct surface *surface = create_surface(gbm->width, gbm->height);
		surface->gbm = gbm;
		return surface;
	}
	return fbdev ?''')
r('''	gl_swap(gl_current(), current_surface->id, 0);
''','''	uint32_t resource = 0;
	struct gbm_surface *gbm = current_surface->gbm;
	if (gbm && !(resource = gbm->next(gbm, gl_current()->transport->drm_fd)))
		return fail(EGL_BAD_ALLOC);
	gl_swap(gl_current(), current_surface->id, resource);
''')
r("EGL_WINDOW_BIT | EGL_PBUFFER_BIT; break","EGL_WINDOW_BIT | EGL_PBUFFER_BIT; break")
open(p+'egl.c','w').write(s)

s=open(p+'gbm-lowland.h').read()
r('''	uint32_t imported[GBM_BUFFERS], resources[GBM_BUFFERS];
};

uint32_t gbm_surface_next(struct gbm_surface *surface, int fd);
''','''	uint32_t imported[GBM_BUFFERS], resources[GBM_BUFFERS];
	/* For eglSwapBuffers(): the next buffer's resource, usable from `fd`. A
	 * pointer, so that libEGL does not need libgbm. */
	uint32_t (*next)(struct gbm_surface *surface, int fd);
};
''')
open(p+'gbm-lowland.h','w').write(s)

s=open(p+'gbm.c').read()
i=s.index("/* For eglSwapBuffers(): the next"); body=s[i:]; s=s[:i].rstrip()+"\n"
body=body.replace("/* For eglSwapBuffers(): the next buffer's resource, usable from `fd`. */\nuint32_t gbm_surface_next","static uint32_t next_buffer")
r("/* Surfaces: buffers that eglSwapBuffers() fills in turn. */\n","/* Surfaces: buffers that eglSwapBuffers() fills in turn. */\n\n"+body.rstrip()+"\n")
r(".format = format, .flags = flags, .front = -1 }",".format = format, .flags = flags, .front = -1,\n					 .next = next_buffer }")
r("uint32_t gbm_bo_get_width(","""char *gbm_format_get_name(uint32_t format, struct gbm_format_name_desc *desc)
{
	memcpy(desc->name, &format, 4);
	desc->name[4] = 0;
	return desc->name;
}

uint32_t gbm_bo_get_width(""")
open(p+'gbm.c','w').write(s)

s=open('packages/webgl/build.sh').read()
r("for file in gles egl transport drm; do","for file in gles egl transport drm gbm; do")
r('-I"$GL_HEADERS" -c','-I"$GL_HEADERS" -I"$GBM_HEADERS" -c')
r('rm -f "$out/libGLESv2.a" "$out/libEGL.a"','rm -f "$out"/lib*.a')
r('"$GUEST_AR" rcs "$out/libEGL.a" "$out/egl.o"\n','"$GUEST_AR" rcs "$out/libEGL.a" "$out/egl.o"\n"$GUEST_AR" rcs "$out/libgbm.a" "$out/gbm.o"\n')
r("#   GL_HEADERS a directory with EGL, GLES2, GLES3 and KHR\n","#   GL_HEADERS a directory with EGL, GLES2, GLES3, KHR and drm-uapi: Mesa's include\n#   GBM_HEADERS a directory with gbm.h: Mesa's src/gbm/main\n")
open('packages/webgl/build.sh','w').write(s)
