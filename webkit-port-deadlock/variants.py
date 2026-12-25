# Scratch builds that send only some init messages through the page. Diagnosis only, not a proposal.
import shutil, os
def make(name, base, edits):
    d=f'/tmp/ab/{name}'; shutil.rmtree(d, ignore_errors=True); shutil.copytree(f'/tmp/ab/{base}', d)
    for f,a,b in edits:
        p=f'{d}/dist/machine/{f}'; s=open(p).read(); assert s.count(a)==1,(name,f,a,s.count(a)); open(p,'w').write(s.replace(a,b))
def via_page(cond):
    return [('worker.js','const direct = new MessageChannel();','''if (%s) {
                    post({ type: "spawn_worker", name, init: { type: "init", fn, arg, vmlinux, memory, user: context, copy: user_memory === UserMemory.Copy, spawn_wait, exec } });
                    if (exec) user.set_successor(exec.control);
                    return 0;
                }
                const direct = new MessageChannel();''' % cond),
            ('boot.js','start_worker(message.name, {\n','start_worker(message.name, message.init ?? {\n')]
make('execpage','main',via_page('exec'))
make('userpage','main',via_page('context'))
make('nonepage','main',via_page('!exec && !context'))
make('fixgc','fix',[('boot.js','start_worker(message.name, message.init);','start_worker(message.name, message.init); for (let n = 0; n < 64; n++) new ArrayBuffer(4 * 2 ** 20).transfer(0);')])
