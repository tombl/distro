/* SPDX-License-Identifier: MIT */

/* Looks up four addresses at once, many times each. */

#include <maxminddb.h>
#include <pthread.h>
#include <stdio.h>
#include <string.h>

struct lookup {
	const char *address;
	char country[3];
};

static MMDB_s db;

static void *look_up(void *arg)
{
	struct lookup *lookup = arg;

	for (int i = 0; i < 1000; i++) {
		int address_error, error;
		MMDB_entry_data_s data;
		MMDB_lookup_result_s result =
			MMDB_lookup_string(&db, lookup->address, &address_error, &error);

		if (address_error || error || !result.found_entry ||
		    MMDB_get_value(&result.entry, &data, "country", "iso_code", NULL) ||
		    !data.has_data || data.type != MMDB_DATA_TYPE_UTF8_STRING ||
		    data.data_size != 2)
			return NULL;
		memcpy(lookup->country, data.utf8_string, 2);
	}
	return lookup;
}

int main(int argc, char **argv)
{
	struct lookup lookups[] = {
		{ "81.2.69.160", "" },
		{ "89.160.20.112", "" },
		{ "175.16.199.1", "" },
		{ "216.160.83.56", "" },
	};
	pthread_t threads[4];

	if (argc != 2 || MMDB_open(argv[1], MMDB_MODE_MMAP, &db))
		return 1;
	for (int i = 0; i < 4; i++)
		if (pthread_create(&threads[i], NULL, look_up, &lookups[i]))
			return 1;
	for (int i = 0; i < 4; i++) {
		void *found;

		pthread_join(threads[i], &found);
		if (!found)
			return 1;
		printf("%s%c", lookups[i].country, i < 3 ? ' ' : '\n');
	}
	MMDB_close(&db);
	return 0;
}
