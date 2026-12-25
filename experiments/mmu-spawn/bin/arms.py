import json
W='/var/tmp/2026-12-22-mmu-spawn'; L='/var/tmp/lowland-perf-prs'
BB='/nix/store/p2mdarsz18kps7vy1h0n870ii5vcby5z-busybox-static-wasm32-unknown-linux-musl-1.37.0/bin/busybox'
MBB='/home/me/lowland-mmu/mmu-busybox/bin/busybox'
CC=['/nix/store/4k97nxv9l70izvnrmsz12s8d5ri86xkb-clang-static-wasm32-unknown-linux-musl-22.1.8',
    '/nix/store/w989q2skz6psy85xa35fh6bjbqkrvr1s-make-static-wasm32-unknown-linux-musl-4.4.1']
b={'stock':(W+'/builds/ccstock','v1',BB,'MMU docs stock host ccstock, kernel d3200c36'),
   'mmu':(W+'/builds/ccv5','v1',BB,'lowland/mmu host v5 + legacy heap adapter, stock-ABI guest binaries'),
   'mmun':(W+'/builds/ccv5','v1',MBB,'same host, MMU-ABI BusyBox'),
   'p409':(W+'/builds/p409','v2',BB,'distro#409 e56a4ae11 / linux#95'),
   'p418':(W+'/builds/p418','v2',BB,'distro#418 (=#415-418)'),
   'p419':(W+'/builds/p419','v2',BB,'distro#419 / linux#99'),
   'p420':(W+'/builds/p420','v2',BB,'distro#420 / linux#100'),
   'p421':(W+'/builds/p421','v2',BB,'distro#421 ca73ec918'),
   'p425':(W+'/builds/p425','v2',BB,'distro#425 cc5b8250f')}
b['p425ash']=(W+'/builds/p425','v2','/var/tmp/2026-12-21-unkernel-bench/bb-build/out/bin/busybox','distro#425 + distro#285 ash posix_spawn BusyBox')
b['p425sparse']=(W+'/builds/p425sparse','v2',BB,'distro#425 + prototype sparse COPY (distro#300 idea)')
b['p425ashsparse']=(W+'/builds/p425sparse','v2',b['p425ash'][2],'#425 + #285 + prototype sparse COPY')
import sys,os
for e in sys.argv[1:]:            # extra arm: name=builddir:like
    n,r=e.split('='); d,like=r.split(':'); b[n]=(d,)+b[like][1:3]+(like+' variant '+os.path.basename(d),)
for n,(root,api,bb,rev) in b.items():
    c=dict(name=n,kind='lowland',host=root+('/dist/machine/index.js' if api=='v2' else '/dist/index.js'),busybox=bb,
           guestDir=W+'/build/wasm32',cpus=1,revision=rev,hostRoot=root,timeoutMs=300000)
    if api=='v2': c['api']='v2'
    json.dump(c,open(f'{W}/harness/arms.d/{n}.json','w'),indent=1)
    cc=dict(c,name=n+'-cc',cpus=4,compile='/var/tmp/lowland-compile-suite',overlaysLinks=CC,
            files={'usr/include/sys/mman.h':'/var/tmp/lowland-compile-suite/headers/sys/mman.h'})
    json.dump(cc,open(f'{W}/harness/arms.d/{n}-cc.json','w'),indent=1)
    for br in ('chromium','firefox','webkit'):
        json.dump(dict(name=f'{n}-{br}',kind='browser',inner=n,browser=br,timeoutMs=300000,
            browsersPath='/nix/store/njyg4nr7cy7g3b1g1a5yw422wn53s8l8-playwright-browsers',
            playwright=W+'/pw/package.json'),open(f'{W}/harness/arms.d/{n}-{br}.json','w'),indent=1)
