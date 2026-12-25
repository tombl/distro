p='packages/lowland/src/platform.ts'; s=open(p).read()
o='''    // The only sign a page gets that a terminated worker has stopped.
    await navigator.locks.request(lock, () => {});
'''
assert o in s
s=s.replace(o,'''    // The only sign a page gets that a terminated worker has stopped. A page
    // that may not use locks waits for ever.
    await navigator.locks.request(lock, () => {}).catch(() => new Promise(() => {}));
''')
o='''      // The page may not use locks. Then it never learns that a worker ended.
'''
assert o in s
s=s.replace(o,'''      // Browsers refuse locks to a page whose user blocks cookies, for one.
''')
open(p,'w').write(s)
