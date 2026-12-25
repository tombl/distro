/* LIBS: -lsodium */
#include <sodium.h>
#include <string.h>
int main(void) { if (sodium_init() < 0) return 1; unsigned char pk[32], sk[32], n[24], c[5+16], m[5]; crypto_box_keypair(pk, sk); randombytes_buf(n, 24); if (crypto_box_easy(c, (void *)"hello", 5, n, pk, sk) || crypto_box_open_easy(m, c, 21, n, pk, sk) || memcmp(m, "hello", 5)) return 2; c[3] ^= 1; if (!crypto_box_open_easy(m, c, 21, n, pk, sk)) return 3; char h[crypto_pwhash_STRBYTES]; return crypto_pwhash_str(h, "pw", 2, 1, 8 << 20) || crypto_pwhash_str_verify(h, "pw", 2) ? 4 : 0; }
