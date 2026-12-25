p='render/gles2/texture.c'
s=open(p).read()
def r(a,b):
    global s
    assert s.count(a)==1,(s.count(a),a); s=s.replace(a,b)
r('#include "render/gles2.h"\n','#include "render/gles2.h"\n#include "render/pixman.h"\n')
r('''static bool gles2_texture_update_from_buffer(''','''/**
 * Like wlr_buffer_begin_data_ptr_access() for reading, but copies the rows from
 * y1 up to y2 of shared memory, which can't be mapped, to private memory.
 */
static bool begin_read(struct wlr_buffer *buffer, int y1, int y2, void **copy,
		void **data, uint32_t *format, size_t *stride) {
	*copy = NULL;
	struct wlr_shm_attributes shm;
	if (!wlr_buffer_get_shm(buffer, &shm)) {
		return wlr_buffer_begin_data_ptr_access(buffer,
			WLR_BUFFER_DATA_PTR_ACCESS_READ, data, format, stride);
	}
	*copy = *data = malloc((size_t)shm.height * shm.stride);
	*format = shm.format;
	*stride = shm.stride;
	if (*copy == NULL || !copy_shm_rows(&shm, *copy, y1, y2, false)) {
		free(*copy);
		return false;
	}
	return true;
}

static void end_read(struct wlr_buffer *buffer, void *copy) {
	if (copy != NULL) {
		free(copy);
	} else {
		wlr_buffer_end_data_ptr_access(buffer);
	}
}

static bool gles2_texture_update_from_buffer(''')
i=s.index('static bool gles2_texture_update_from_buffer('); j=s.index('void gles2_texture_destroy(')
f=s[i:j]
f=f.replace('''	void *data;
	uint32_t format;
	size_t stride;
	if (!wlr_buffer_begin_data_ptr_access(buffer,
			WLR_BUFFER_DATA_PTR_ACCESS_READ, &data, &format, &stride)) {''','''	void *copy, *data;
	uint32_t format;
	size_t stride;
	const pixman_box32_t *extents = pixman_region32_extents(damage);
	if (!begin_read(buffer, extents->y1, extents->y2, &copy, &data, &format, &stride)) {''')
f=f.replace('wlr_buffer_end_data_ptr_access(buffer)','end_read(buffer, copy)')
s=s[:i]+f+s[j:]
i=s.index('struct wlr_texture *gles2_texture_from_buffer(')
f=s[i:]
print(f)
f=f.replace('	void *data;','	void *copy, *data;')
import re
f=re.sub(r'wlr_buffer_begin_data_ptr_access\(buffer,\s*WLR_BUFFER_DATA_PTR_ACCESS_READ, &data, &format, &stride\)','begin_read(buffer, 0, buffer->height, &copy, &data, &format, &stride)',f)
f=f.replace('wlr_buffer_end_data_ptr_access(buffer)','end_read(buffer, copy)')
s=s[:i]+f
open(p,'w').write(s)
