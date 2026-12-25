def edit(p,pairs):
    s=open(p).read()
    for a,b in pairs:
        assert s.count(a)==1,(p,s.count(a),a); s=s.replace(a,b)
    open(p,'w').write(s)
g='packages/webgl/guest/'
edit(g+'gl.h',[('''/* What EGLImage points to: a host resource, held by a GEM handle. */
struct gl_image {
	int fd;
	uint32_t handle, resource;
};''','''/* What EGLImage points to. A context imports the dma-buf when it first uses the
 * image, because programs create images with no context current. */
struct gl_image {
	int dmabuf, fd;
	uint32_t handle, resource;
};'''),
('/* Buffers that processes share. Each returns a GEM handle, or 0. */','/* Buffers that processes share. Each returns a GEM handle, or 0. Importing a\n * buffer that `fd` already has gives the same handle, so they are counted. */')])
edit(g+'drm.c',[('''uint32_t gl_drm_import(''','''struct handle {
	int fd, users;
	uint32_t handle;
	struct handle *next;
};
static struct handle *handles;
static pthread_mutex_t handles_lock = PTHREAD_MUTEX_INITIALIZER;

static struct handle **find_handle(int fd, uint32_t handle)
{
	struct handle **slot = &handles;
	while (*slot && ((*slot)->fd != fd || (*slot)->handle != handle))
		slot = &(*slot)->next;
	return slot;
}

static void use_handle(int fd, uint32_t handle)
{
	struct handle **slot = find_handle(fd, handle);
	if (!*slot) {
		*slot = malloc(sizeof(**slot));
		**slot = (struct handle){ .fd = fd, .handle = handle };
	}
	(*slot)->users++;
}

void gl_drm_close(int fd, uint32_t handle)
{
	pthread_mutex_lock(&handles_lock);
	struct handle **slot = find_handle(fd, handle), *found = *slot;
	if (found && !--found->users) {
		*slot = found->next;
		free(found);
		close_handle(fd, handle);
	}
	pthread_mutex_unlock(&handles_lock);
}

uint32_t gl_drm_import('''),
('''	struct drm_prime_handle prime = { .fd = dmabuf };
	if (drm_ioctl(fd, DRM_IOCTL_PRIME_FD_TO_HANDLE, &prime))
		return 0;
	struct drm_virtgpu_resource_info info = { .bo_handle = prime.handle };
	if (drm_ioctl(fd, DRM_IOCTL_VIRTGPU_RESOURCE_INFO, &info)) {
		close_handle(fd, prime.handle);
		return 0;
	}
''','''	struct drm_prime_handle prime = { .fd = dmabuf };
	pthread_mutex_lock(&handles_lock);
	int failed = drm_ioctl(fd, DRM_IOCTL_PRIME_FD_TO_HANDLE, &prime);
	if (!failed)
		use_handle(fd, prime.handle);
	pthread_mutex_unlock(&handles_lock);
	if (failed)
		return 0;
	struct drm_virtgpu_resource_info info = { .bo_handle = prime.handle };
	if (drm_ioctl(fd, DRM_IOCTL_VIRTGPU_RESOURCE_INFO, &info)) {
		gl_drm_close(fd, prime.handle);
		return 0;
	}
'''),
('''	*resource = create.res_handle;
	return create.bo_handle;''','''	pthread_mutex_lock(&handles_lock);
	use_handle(fd, create.bo_handle);
	pthread_mutex_unlock(&handles_lock);
	*resource = create.res_handle;
	return create.bo_handle;'''),
('void gl_drm_close(int fd, uint32_t handle) { close_handle(fd, handle); }\n\n',''),
('	close_handle(t->fd, t->reply_handle);\n','	if (t->reply_handle)\n		gl_drm_close(t->fd, t->reply_handle);\n'),
('#include <poll.h>','#include <poll.h>\n#include <pthread.h>')])
s=open(g+'egl.c').read()
i=s.index('/* Images: a dma-buf'); j=s.index('/* The host reads these formats')
s=s[:i]+'''/* Images: a dma-buf that this process received, or that it creates. */

static EGLImage create_image(EGLenum target, const EGLint *attribs)
{
	int dmabuf = -1;
	for (; attribs && *attribs != EGL_NONE; attribs += 2)
		if (attribs[0] == EGL_DMA_BUF_PLANE0_FD_EXT)
			dmabuf = fcntl(attribs[1], F_DUPFD_CLOEXEC, 0);
	if (target != EGL_LINUX_DMA_BUF_EXT || dmabuf < 0) {
		fail(EGL_BAD_PARAMETER);
		return EGL_NO_IMAGE;
	}
	struct gl_image *image = malloc(sizeof(*image));
	*image = (struct gl_image){ .dmabuf = dmabuf };
	return image;
}

'''+s[j:]
a='''	gl_drm_close(image->fd, image->handle);
	free(image);'''
assert a in s
s=s.replace(a,'''	if (image->handle)
		gl_drm_close(image->fd, image->handle);
	close(image->dmabuf);
	free(image);''')
open(g+'egl.c','w').write(s)
s=open(g+'gles.c').read()
a='GL_APICALL void GL_APIENTRY glEGLImageTargetTexture2DOES('
s=s.replace(a,'''static GLuint image_resource(struct gl_image *image)
{
	int fd = current->transport->drm_fd;
	if (image->handle && image->fd != fd) {
		gl_drm_close(image->fd, image->handle);
		image->handle = 0;
	}
	if (!image->handle) {
		image->fd = fd;
		image->handle = gl_drm_import(fd, image->dmabuf, &image->resource);
	}
	if (!image->handle)
		current->error = GL_INVALID_OPERATION;
	return image->handle ? image->resource : 0;
}

'''+a,1)
s=s.replace('''	enc_lgImageTexture(target, ((struct gl_image *)image)->resource);''','''	GLuint resource = image_resource(image);
	if (resource)
		enc_lgImageTexture(target, resource);''')
s=s.replace('''	enc_lgImageRenderbuffer(((struct gl_image *)image)->resource);''','''	GLuint resource = image_resource(image);
	if (resource)
		enc_lgImageRenderbuffer(resource);''')
open(g+'gles.c','w').write(s)
p='packages/webgl/demo/isolation.c'
s=open(p).read()
s=s.replace('struct gl_image forged = { .resource = resource };','struct gl_image forged = { .fd = gl_current()->transport->drm_fd, .handle = 1, .resource = resource };')
open(p,'w').write(s)
