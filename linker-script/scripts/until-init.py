import subprocess,sys,time,os
t=time.time(); p=subprocess.Popen(sys.argv[1:],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,env=dict(os.environ,MS='30000'))
buf=b''
while time.time()-t<30:
    d=os.read(p.stdout.fileno(),65536)
    if not d: break
    buf+=d
    if b'Run /init' in buf: print('init after %.2fs'%(time.time()-t)); break
else: pass
if b'Run /init' not in buf: print('NO INIT; last:',buf[-120:])
p.kill()
