import sys
p=sys.argv[1]; s=open(p).read()
def sub(a,b):
    global s
    assert s.count(a)==1,a
    s=s.replace(a,b)
sub('''	struct drm_virtgpu_context_set_param param = {
		VIRTGPU_CONTEXT_PARAM_CAPSET_ID, CAPSET_LOWLAND_GL,
	};
	struct drm_virtgpu_context_init init = {
		.num_params = 1, .ctx_set_params = (uintptr_t)&param,
	};
''','''	struct drm_virtgpu_context_set_param params[] = {
		{ VIRTGPU_CONTEXT_PARAM_CAPSET_ID, CAPSET_LOWLAND_GL },
		{ VIRTGPU_CONTEXT_PARAM_NUM_RINGS, 2 },
	};
	struct drm_virtgpu_context_init init = {
		.num_params = 2, .ctx_set_params = (uintptr_t)params,
	};
''')
sub('''		   int *fence)
{''','''		   int *fence, uint32_t ring)
{''')
sub('.flags = fence ? VIRTGPU_EXECBUF_FENCE_FD_OUT : 0, .fence_fd = -1,','''.flags = VIRTGPU_EXECBUF_RING_IDX | (fence ? VIRTGPU_EXECBUF_FENCE_FD_OUT : 0),
		.fence_fd = -1, .ring_idx = ring,''')
sub('cmds, len, reply_len, NULL)','cmds, len, reply_len, NULL, 0)')
sub('if (execute(t, cmds, len, 0, &fence))','if (execute(t, cmds, len, 0, &fence, 1))')
sub('cmds, len, 0, &fence) ? -1','cmds, len, 0, &fence, 0) ? -1')
open(p,'w').write(s)
