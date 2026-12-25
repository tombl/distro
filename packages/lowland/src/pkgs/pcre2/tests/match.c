/* SPDX-License-Identifier: MIT */
#define PCRE2_CODE_UNIT_WIDTH 8
#include <pcre2.h>
#include <stdio.h>
#include <string.h>

/* Prints the named part of the subject that the pattern matches. */
int main(void)
{
	const char *pattern = "(?<=v)(?<major>\\p{Nd}+)\\.(\\d+)(?!\\d)";
	const char *subject = "caf\u00e9 v12.34";
	int error;
	PCRE2_SIZE offset;
	PCRE2_UCHAR major[8];
	PCRE2_SIZE length = sizeof(major);
	pcre2_code *code = pcre2_compile((PCRE2_SPTR)pattern, PCRE2_ZERO_TERMINATED,
					 PCRE2_UTF | PCRE2_UCP, &error, &offset, NULL);
	if (!code)
		return 1;
	pcre2_match_data *match = pcre2_match_data_create_from_pattern(code, NULL);
	int groups = pcre2_match(code, (PCRE2_SPTR)subject, strlen(subject), 0, 0, match, NULL);
	if (pcre2_substring_copy_byname(match, (PCRE2_SPTR)"major", major, &length) != 0)
		return 2;
	printf("%d groups, major %s\n", groups, (char *)major);
	pcre2_match_data_free(match);
	pcre2_code_free(code);
	return 0;
}
