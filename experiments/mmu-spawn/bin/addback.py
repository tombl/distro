# Copies the MMU host and adds back work that only the stock NOMMU host does.
#   succ: every exec starts one more worker, which makes a kernel instance and signals (stock's exec successor)
#   copy: a clone child allocates a private memory and copies the parent's image size into it;
#         an exec allocates a fresh memory (stock's per-process WebAssembly.Memory)
import shutil, sys, os
W='/var/tmp/2026-12-22-mmu-spawn/builds'
def rep(s,a,b):
    assert s.count(a)==1,(s.count(a),a); return s.replace(a,b)
for name,succ,copy in (('mmu-succ',1,0),('mmu-copy',0,1),('mmu-both',1,1)):
    d=f'{W}/{name}'; shutil.copytree(f'{W}/ccv5',d,dirs_exist_ok=True)
    p=d+'/dist/worker.js'; s=open(f'{W}/ccv5/dist/worker.js').read()
    alloc='const held=new WebAssembly.Memory({initial:%s,maximum:4096,shared:true});globalThis.__held=held;'
    if succ:
        s=rep(s,'                    return pending_context.image.pages;\n','''                    if (context) {
                        const c = new Int32Array(new SharedArrayBuffer(4)), ch = new MessageChannel();
                        postMessage({ type: "spawn_worker", name: "succ", port: ch.port1 }, [ch.port1]);
                        ch.port2.postMessage({ type: "init", succ: c, pages: %s, vmlinux: get_kernel_module(), memory: kernel_memory, user: null });
                        Atomics.wait(c, 0, 0);
                    }
                    return pending_context.image.pages;
''' % ('pending_context.image.pages' if copy else '0'))
        s=rep(s,'function user_imports({ kernel_memory,','let kmod; const get_kernel_module = () => kmod;\nfunction user_imports({ kernel_memory,')
        s=rep(s,'    memory.grow(0);\n','''    memory.grow(0);
    kmod = vmlinux;
    if (init.succ) {
        if (init.pages) globalThis.__held = new WebAssembly.Memory({ initial: init.pages, maximum: 4096, shared: true });
        const u = user_imports({ kernel_memory: memory, get_kernel_instance: () => null, context: null });
        globalThis.__ki = new WebAssembly.Instance(vmlinux, worker_imports(init, u));
        Atomics.store(init.succ, 0, 1); Atomics.notify(init.succ, 0);
        postMessage({ type: "worker_exit" }); platform.quit();
        return;
    }
''')
    if copy:
        s=rep(s,'                const pgd = get_kernel_instance().exports.user_pgd();\n                instance = instantiate(context.image.module, pgd);\n','''                {
                    const n = context.image.pages;
                    globalThis.__held = new WebAssembly.Memory({ initial: n, maximum: 4096, shared: true });
                    new Uint8Array(globalThis.__held.buffer).set(new Uint8Array(kernel_memory.buffer, 0, n * 65536));
                }
                const pgd = get_kernel_instance().exports.user_pgd();
                instance = instantiate(context.image.module, pgd);
''')
        if not succ:
            s=rep(s,'                    return pending_context.image.pages;\n','''                    globalThis.__held = new WebAssembly.Memory({ initial: pending_context.image.pages, maximum: 4096, shared: true });
                    return pending_context.image.pages;
''')
    open(p,'w').write(s)
