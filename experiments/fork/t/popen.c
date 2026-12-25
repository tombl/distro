#include <stdio.h>
#include <errno.h>
#include <string.h>
#include <pthread.h>
#include "../lib/fork-wasm.h"
#include <unistd.h>
#include <sys/wait.h>
static void a(void){puts("prepare");} static void b(void){puts("parent");} static void c(void){puts("child");}
int main(int argc,char**argv){ setvbuf(stdout,0,_IOLBF,0); for(int k=0;k<2;k++){ errno=0; FILE*f=popen("echo popened; echo err >&2","r"); char b[32]=""; char*r=0; if(f) r=fgets(b,32,f); int e=errno; int s=f?pclose(f):-1; printf("%d: f=%p r=%p errno=%d %s status=%x b=%s\n",k,(void*)f,(void*)r,e,strerror(e),s,b);
#ifdef F
 pid_t p=fork(); if(!p)_exit(0); waitpid(p,0,0);
#endif
 }
 printf("atfork=%d\n", pthread_atfork(a,b,c));
#ifdef F
 pid_t p=fork(); if(!p)_exit(0); waitpid(p,0,0);
#endif
 return 0;}
