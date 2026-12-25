/* LIBS: -lmd */
#include <sha2.h>
#include <md5.h>
#include <string.h>
int main(void) { char b[100]; return strncmp(SHA256Data((void *)"abc", 3, b), "ba7816bf", 8) || strncmp(MD5Data((void *)"abc", 3, b), "90015098", 8); }
