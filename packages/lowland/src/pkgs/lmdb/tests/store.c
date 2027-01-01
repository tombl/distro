/* SPDX-License-Identifier: MIT */

/* store fill DIR: writes many records in one database, in several transactions,
 * with a reader that must keep seeing the first of them.
 * store hold DIR: opens the database until its input ends. */

#include <lmdb.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#define ROUNDS 5
#define RECORDS 20000

#define CHECK(call)                                                            \
	do {                                                                   \
		int error = call;                                              \
		if (error) {                                                   \
			fprintf(stderr, "%s: %s\n", #call, mdb_strerror(error)); \
			exit(1);                                               \
		}                                                              \
	} while (0)

static MDB_env *env;
static MDB_dbi dbi;

/* The record's round, repeated. Every 1,000th fills several pages. */
static size_t value_size(int i)
{
	return i % 1000 ? 100 : 10000;
}

static void write_round(int round)
{
	static char value[10000];
	MDB_txn *txn;

	CHECK(mdb_txn_begin(env, NULL, 0, &txn));
	CHECK(mdb_dbi_open(txn, "records", MDB_CREATE, &dbi));
	memset(value, 'a' + round, sizeof(value));
	for (int i = 0; i < RECORDS; i++) {
		char name[16];
		MDB_val key = { snprintf(name, sizeof(name), "%08d", i * 7919 % RECORDS), name };
		MDB_val data = { value_size(i * 7919 % RECORDS), value };

		CHECK(mdb_put(txn, dbi, &key, &data, 0));
	}
	CHECK(mdb_txn_commit(txn));
}

/* Whether every record is there, in order, from this round. */
static void check_round(MDB_txn *txn, int round)
{
	MDB_cursor *cursor;
	MDB_val key, data;
	int count = 0, error;

	CHECK(mdb_cursor_open(txn, dbi, &cursor));
	while (!(error = mdb_cursor_get(cursor, &key, &data, MDB_NEXT))) {
		const char *value = data.mv_data;
		char name[16];

		snprintf(name, sizeof(name), "%08d", count);
		if (memcmp(key.mv_data, name, key.mv_size) || data.mv_size != value_size(count) ||
		    value[0] != 'a' + round || value[data.mv_size - 1] != 'a' + round) {
			fprintf(stderr, "record %d is wrong in round %d\n", count, round);
			exit(1);
		}
		count++;
	}
	mdb_cursor_close(cursor);
	if (error != MDB_NOTFOUND || count != RECORDS) {
		fprintf(stderr, "%d records: %s\n", count, mdb_strerror(error));
		exit(1);
	}
}

static void *read_first(void *txn)
{
	for (int i = 0; i < 2 * ROUNDS; i++)
		check_round(txn, 0);
	return NULL;
}

int main(int argc, char **argv)
{
	MDB_txn *first, *last;
	pthread_t reader;

	if (argc != 3)
		return 1;
	CHECK(mdb_env_create(&env));
	CHECK(mdb_env_set_mapsize(env, (mdb_size_t)8 << 30));
	CHECK(mdb_env_set_maxdbs(env, 1));
	CHECK(mdb_env_open(env, argv[2], MDB_NOTLS, 0600));
	if (!strcmp(argv[1], "hold")) {
		char byte;

		puts("open");
		fflush(stdout);
		return read(0, &byte, 1) != 0;
	}

	write_round(0);
	CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &first));
	if (pthread_create(&reader, NULL, read_first, first))
		return 1;
	for (int round = 1; round < ROUNDS; round++)
		write_round(round);
	CHECK(mdb_txn_begin(env, NULL, MDB_RDONLY, &last));
	check_round(last, ROUNDS - 1);
	pthread_join(reader, NULL);
	mdb_txn_abort(last);
	mdb_txn_abort(first);
	mdb_env_close(env);
	printf("%d records, %d times\n", RECORDS, ROUNDS);
	return 0;
}
