#include "wasm32/map.c"
#include <stdio.h>
#include <stdlib.h>
static char *arena, *cur; static int jump_at, calls; static size_t jump;
void *fake_sbrk(intptr_t n){ if(++calls==jump_at){cur+=jump;} char*o=cur; if(cur+n>arena+(64<<20)){errno=ENOMEM;return(void*)-1;} cur+=n; return o; }
static size_t freebytes(void){size_t t=0;for(struct free_map*m=free_maps;m;m=m->next){assert(!((uintptr_t)m&4095)&&m->len&&!(m->len&4095));assert(!m->next||(char*)m+m->len<(char*)m->next);t+=m->len;}return t;}
int main(void){
 arena=aligned_alloc(65536,80<<20); memset(arena,0,80<<20);
 int extend_hits=0,grow_hits=0;
 for(size_t j=0;j<9000;j+=(j<40?1:97)) for(size_t len=4096;len<=5*4096;len+=4096){
  free_maps=0; cur=arena+(j*7%4096)/16*16; char*start=cur; jump=j; calls=0; jump_at=2;            /* between sbrk(0) and sbrk(n) */
  char*p=__malloc_map_alloc(len-5); assert(p!=(void*)-1&&!((uintptr_t)p&4095)&&p>=start&&p+len<=cur); size_t f=freebytes(); if(f)extend_hits++;
  for(size_t i=0;i<len;i++)assert(!p[i]);
  assert((size_t)(cur-start)-j-len-f<3*4096);                                                 /* only partial pages are lost */
  memset(p,1,len); calls=0; jump_at=2; f=freebytes(); char*b=cur;
  char*q=__malloc_map_resize(p,len,len+3*4096);
  if(q==(void*)-1){grow_hits++; assert(freebytes()>=f+2*4096-(b==p+len?0:4096*9)); __malloc_map_free(p,len);} else {assert(q==p);__malloc_map_free(p,len+3*4096);} freebytes(); memset(arena,0,1<<20);
 }
 printf("native ok extend_race=%d grow_race=%d depth=%d\n",extend_hits,grow_hits,depth);
}
