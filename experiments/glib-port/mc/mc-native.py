# Types two commands into native mc, with and without a pause between them.
import os,pty,sys,time,select,struct,fcntl,termios,shutil
mc=sys.argv[1]
def run(shell,between,n):
    d='/tmp/mcn'; shutil.rmtree(d,ignore_errors=True); os.makedirs(d+'/from'); os.makedirs(d+'/to')
    pid,fd=pty.fork()
    if pid==0:
        os.execve(mc,['mc',d+'/from',d+'/to'],dict(TERM='xterm-256color',SHELL=shell,HOME=d,LANG='C.UTF-8',PATH='/usr/bin:/bin',MC_DATADIR='/tmp/debmc/root/usr/share/mc'))
    fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack('HHHH',24,80,0,0))
    out=b''
    def pump(t,until=None):
        nonlocal out
        end=time.time()+t
        while time.time()<end:
            if select.select([fd],[],[],.02)[0]:
                try: out+=os.read(fd,65536)
                except OSError: return
            if until and until in out: return
    pump(10,b'Quit'); ok=b'Quit' in out
    pump(1)
    os.write(fd,b'x=5\r'); pump(between)
    os.write(fd,b'echo $x >'+d.encode()+b'/x\r'); pump(3)
    try: r=open(d+'/x').read()
    except FileNotFoundError: r=None
    os.kill(pid,9); os.waitpid(pid,0); os.close(fd)
    print(shell,'pause',between,'drew',ok,'x=',repr(r),flush=True)
for sh in sys.argv[2:]:
    for b in (0,0,0,2): run(sh,b,0)
