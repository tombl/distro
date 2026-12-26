/* SPDX-License-Identifier: MIT */

#include <sys/types.h>

#include <md5.h>
#include <sha1.h>
#include <sha2.h>
#include <stdio.h>

int main(int argc, char **argv)
{
	static const unsigned char text[] = "abc";
	char hex[SHA256_DIGEST_STRING_LENGTH];

	if (argc != 2)
		return 1;
	puts(MD5Data(text, 3, hex));
	puts(SHA1Data(text, 3, hex));
	puts(SHA256Data(text, 3, hex));
	if (!SHA256File(argv[1], hex))
		return 1;
	puts(hex);
	return 0;
}
