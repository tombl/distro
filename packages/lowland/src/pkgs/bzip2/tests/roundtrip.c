#include <bzlib.h>
#include <stdio.h>
#include <string.h>

int main(void)
{
	char input[4096], packed[8192], output[4096];
	unsigned packed_len = sizeof(packed), output_len = sizeof(output);

	for (size_t i = 0; i < sizeof(input); i++)
		input[i] = "the quick brown fox "[i % 20];
	if (BZ2_bzBuffToBuffCompress(packed, &packed_len, input, sizeof(input), 9, 0, 0) != BZ_OK ||
	    packed_len >= sizeof(input))
		return 1;
	if (BZ2_bzBuffToBuffDecompress(output, &output_len, packed, packed_len, 0, 0) != BZ_OK ||
	    output_len != sizeof(input) || memcmp(input, output, sizeof(input)) != 0)
		return 2;

	printf("%s round trip\n", BZ2_bzlibVersion());
	return fclose(stdout) != 0;
}
