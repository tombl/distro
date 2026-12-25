static _Thread_local int before = 1;
_Thread_local int elsewhere = 41;
int *address_elsewhere(void) { before++; return &elsewhere; }
