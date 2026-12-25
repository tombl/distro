p='packages/webgl/guest/egl.c'
s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
r('/* EGL 1.5 over the GL stream: one display, one RGBA8 D24S8 config. */','/* EGL 1.5 over the GL stream: one display, and D24S8 configs with and without\n * alpha. Drawing always has alpha; only what the config reports differs. */')
r('static int display_storage, config_storage;','static int display_storage, configs[2];')
r('#define CONFIG ((EGLConfig)&config_storage)\n','')
r('	(void)dpy, (void)config;\n	switch (attribute) {','	bool alpha = config != &configs[1];\n	(void)dpy;\n	switch (attribute) {')
r('case EGL_BUFFER_SIZE: *value = 32; break;','case EGL_BUFFER_SIZE: *value = alpha ? 32 : 24; break;\n	case EGL_ALPHA_SIZE: *value = alpha ? 8 : 0; break;')
r('case EGL_BLUE_SIZE: case EGL_ALPHA_SIZE:','case EGL_BLUE_SIZE:')
r('case EGL_CONFIG_ID: *value = 1; break;\n	case EGL_NATIVE','case EGL_CONFIG_ID: *value = alpha ? 1 : 2; break;\n	case EGL_NATIVE')
r('*value = gbm_platform ? GBM_FORMAT_ARGB8888 : 0; break;','\n		*value = !gbm_platform ? 0 : alpha ? GBM_FORMAT_ARGB8888 : GBM_FORMAT_XRGB8888;\n		break;')
s=s.replace('EGL_NATIVE_VISUAL_ID: \n','EGL_NATIVE_VISUAL_ID:\n')
i=s.index('EGLBoolean eglChooseConfig('); j=s.index('EGLBoolean eglGetConfigs(')
s=s[:i]+'''static bool matches(EGLDisplay dpy, EGLConfig config, const EGLint *attribs)
{
	for (; attribs && *attribs != EGL_NONE; attribs += 2) {
		EGLint value;
		eglGetConfigAttrib(dpy, config, attribs[0], &value);
		if (attribs[1] == EGL_DONT_CARE)
			continue;
		switch (attribs[0]) {
		case EGL_SURFACE_TYPE: case EGL_RENDERABLE_TYPE: case EGL_CONFORMANT:
			if ((value & attribs[1]) != attribs[1])
				return false;
			break;
		case EGL_RED_SIZE: case EGL_GREEN_SIZE: case EGL_BLUE_SIZE: case EGL_ALPHA_SIZE:
		case EGL_BUFFER_SIZE: case EGL_DEPTH_SIZE: case EGL_STENCIL_SIZE: case EGL_SAMPLES:
		case EGL_SAMPLE_BUFFERS:
			if (value < attribs[1])
				return false;
			break;
		case EGL_CONFIG_ID:
			if (value != attribs[1])
				return false;
		}
	}
	return true;
}

EGLBoolean eglChooseConfig(EGLDisplay dpy, const EGLint *attribs, EGLConfig *out, EGLint size,
			   EGLint *count)
{
	*count = 0;
	for (int i = 0; i < 2; i++) {
		if (!matches(dpy, &configs[i], attribs))
			continue;
		if (out && *count < size)
			out[*count] = &configs[i];
		if (!out || *count < size)
			++*count;
	}
	return EGL_TRUE;
}

'''+s[j:]
s=s.replace('EGLBoolean eglGetConfigs(EGLDisplay dpy, EGLConfig *configs, EGLint size, EGLint *count)\n{\n	return eglChooseConfig(dpy, NULL, configs, size, count);','EGLBoolean eglGetConfigs(EGLDisplay dpy, EGLConfig *out, EGLint size, EGLint *count)\n{\n	return eglChooseConfig(dpy, NULL, out, size, count);')
open(p,'w').write(s)
