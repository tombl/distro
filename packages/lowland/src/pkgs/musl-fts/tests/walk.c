/* SPDX-License-Identifier: MIT */

#include <errno.h>
#include <fts.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>

static int by_name(const FTSENT **a, const FTSENT **b)
{
	return strcmp((*a)->fts_name, (*b)->fts_name);
}

int main(int argc, char **argv)
{
	FTS *tree = argc == 2 ? fts_open(argv + 1, FTS_PHYSICAL, by_name) : NULL;
	FTSENT *entry;

	if (!tree)
		return 1;
	while ((entry = fts_read(tree))) {
		if (entry->fts_info == FTS_D)
			printf("%s directory\n", entry->fts_path);
		else if (entry->fts_info == FTS_F)
			printf("%s %d bytes\n", entry->fts_path,
			       (int)entry->fts_statp->st_size);
		else if (entry->fts_info == FTS_SL)
			printf("%s link\n", entry->fts_path);
		else if (entry->fts_info != FTS_DP)
			return 1;
	}
	return errno || fts_close(tree);
}
