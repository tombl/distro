# Adds per-worker phase timestamps to copies of the stock and MMU hosts. Each worker appends one JSON line on exit.
import shutil
W='/var/tmp/2026-12-22-mmu-spawn/builds'
def rep(s,a,b,n=1):
    assert s.count(a)==n,(s.count(a),a); return s.replace(a,b)
HEAD='''const __T=[["js",performance.timeOrigin+performance.now()]];const __t=(n)=>__T.push([n,performance.timeOrigin+performance.now()]);
const __flush=()=>{__t("exit");process.getBuiltinModule("fs").appendFileSync(process.env.TRACE,JSON.stringify(__T)+"\\n")};
'''
for src,name in (('ccstock','stock-trace'),('ccv5','mmu-trace')):
    d=f'{W}/{name}'; shutil.copytree(f'{W}/{src}',d,dirs_exist_ok=True)
    s=open(f'{W}/{src}/dist/worker.js').read()
    s=rep(s,'            worker_exit() {\n','            worker_exit() {\n                __flush();\n')
    s=rep(s,'                    type: "init",\n','                    type: "init", t0: performance.timeOrigin+performance.now(), kind: %s,\n'%('exec?"exec":user_memory===UserMemory.Copy?"copy":"share"' if src=='ccstock' else '"share"'))
    s=rep(s,'function start(init) {\n','function start(init) {\n    if(init.t0)__T.unshift([init.kind,init.t0]);\n    __t("init");\n')
    s=rep(s,'            compile_begin(size) {\n','            compile_begin(size) {\n                __t("cbegin");\n')
    s=rep(s,'                const bytes = pending_module_bytes;\n','                __t("cread");\n                const bytes = pending_module_bytes;\n')
    if src=='ccstock':
        s=rep(s,'function quit() {\n','function quit() {\n    __flush();\n')
        s=rep(s,'    const context = take_user_context(init);\n','    const context = take_user_context(init);\n    __t("mem");\n')
        s=rep(s,'        instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));\n','        instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));\n        __t("kinst");\n')
        s=rep(s,'        user.prepare();\n','        user.prepare();\n        __t("uinst");\n')
        s=rep(s,'                pending_image = { module, minimum_pages: minimum, maximum_pages: maximum };\n','                pending_image = { module, minimum_pages: minimum, maximum_pages: maximum };\n                __t("compiled");\n')
        s=rep(s,'            exec_instantiate() {\n','            exec_instantiate() {\n                __t("prepared");\n')
        s=rep(s,'        instance.exports.__indirect_function_table.get(fn >>> 0)(arg);\n','        __t("enter");\n        instance.exports.__indirect_function_table.get(fn >>> 0)(arg);\n')
    else:
        s=rep(s,'    const instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));\n','    const instance = new WebAssembly.Instance(vmlinux, worker_imports(init, user));\n    __t("kinst");\n    __t("enter");\n')
        s=rep(s,'                    return pending_context.image.pages;\n','                    __t("compiled");\n                    return pending_context.image.pages;\n')
        s=rep(s,'            exec_instantiate() {\n','            exec_instantiate() {\n                __t("prepared");\n')
        s=rep(s,'                instance = instantiate(context.image.module, pgd);\n','                instance = instantiate(context.image.module, pgd);\n                __t("uinst");\n')
    open(d+'/dist/worker.js','w').write(HEAD+s)
