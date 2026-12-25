void *memset(void *, int, __SIZE_TYPE__);
extern void bad(void), good(void), ext(void);
static char bss[1 << 20];
static void dirty(void) { memset(bss, 0x5a, sizeof(bss)); ext(); memset(bss, 0, sizeof(bss)); }
static void check(void) { for (unsigned i = 0; i < sizeof(bss); i++) if (bss[i]) { bad(); return; } good(); }
int main(int argc, char **argv) { if (argc > 2) check(); else dirty(); return 0; }
